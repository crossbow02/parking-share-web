(function () {
  var $ = function (id) { return document.getElementById(id); };
  var KEY = 'parkshare.v1';
  var ROWS_KEY = 'parkshare.rows'; // 마지막으로 받은 기록 목록 (앱을 열자마자 보여주기용)

  function load(k) { try { return JSON.parse(localStorage.getItem(k || KEY)); } catch (e) { return null; } }
  function save(v, k) { try { localStorage.setItem(k || KEY, JSON.stringify(v)); } catch (e) {} }
  var S = load() || {};

  // 링크로 설정 전달: ?u=...&t=...&who=...&rule=...  (배우자 폰 설정용). 적용 후 주소창에서 제거
  // 일부만 보내도 됨 (예: ?rule=0-19:B2 → 기본 층 규칙만 바꾸고 나머지 설정은 유지)
  var q = new URLSearchParams(location.search);
  var LINK_KEYS = ['u', 't', 'who', 'fl', 'rad', 'rule'];
  if (LINK_KEYS.some(function (k) { return q.has(k); })) {
    LINK_KEYS.forEach(function (k) { if (q.get(k)) S[k] = q.get(k); });
    var linkApplied = true;
    save(S);
    history.replaceState(null, '', location.pathname);
  }

  function api(params) {
    var qs = new URLSearchParams(Object.assign({ token: S.t }, params)).toString();
    return fetch(S.u + '?' + qs, { redirect: 'follow' }).then(function (r) { return r.json(); });
  }

  function dist(a, b, c, d) { // 미터 (haversine)
    var R = 6371000, rad = Math.PI / 180;
    var dLat = (c - a) * rad, dLng = (d - b) * rad;
    var x = Math.sin(dLat / 2) ** 2 + Math.cos(a * rad) * Math.cos(c * rad) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(x));
  }

  function getPos() {
    return new Promise(function (res, rej) {
      if (!navigator.geolocation) return rej(new Error('이 브라우저는 위치를 지원하지 않아요'));
      navigator.geolocation.getCurrentPosition(res, rej,
        { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
    });
  }

  function floorsList() {
    return (S.fl || 'B2,B3,B4').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
  }

  // ── 시간대별 기본 층 규칙 (폰마다 따로 설정) ──
  // 예: "0-19:B2"  → 0시~19시 전에는 B2
  //     "~19:B2, 19~:B3" → 19시 전 B2, 이후 B3 (시작/끝 생략 가능, 22-6 처럼 자정 넘김도 가능)
  function parseRules(text) {
    return String(text || '').split(',').map(function (part) {
      var m = part.match(/^\s*(\d{0,2})\s*[-~]\s*(\d{0,2})\s*:\s*(\S+)\s*$/);
      if (!m) return null;
      return { from: m[1] === '' ? 0 : +m[1], to: m[2] === '' ? 24 : +m[2], floor: m[3] };
    }).filter(Boolean);
  }
  function ruleFloor(date) {
    var h = date.getHours() + date.getMinutes() / 60;
    var rules = parseRules(S.rule);
    for (var i = 0; i < rules.length; i++) {
      var r = rules[i];
      var hit = r.from <= r.to ? (h >= r.from && h < r.to) : (h >= r.from || h < r.to);
      if (hit) return r.floor;
    }
    return '';
  }

  var VERSION = '2026.12.11-2';

  // 집: "집 B3" / 외부: "야외" (캘린더 제목과 같은 규칙)
  function label(o) {
    return o.mode === 'home' ? '집 ' + (o.floor || '층 미입력') : (o.floor || '야외');
  }

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function nowStr() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' +
      pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  // ── 기록 목록: 폰에 기억해 둔 값을 먼저 보여주고, 서버 값이 오면 바꿔 끼움 ──
  var rows = load(ROWS_KEY) || [];

  // 서버에 보내는 중인 층 입력 (서버 목록이 먼저 도착해도 화면에서 되돌아가지 않게 덮어씀)
  var pending = {};
  function withPending(list) {
    return (list || []).map(function (o) {
      var f = pending[String(o.id)];
      return f ? Object.assign({}, o, { floor: f, mode: 'home' }) : o;
    });
  }

  function setRows(list) {
    rows = withPending(list).slice(0, 10);
    save(rows, ROWS_KEY);
    render();
  }

  // 화면에서 먼저 반영 (서버 응답 전)
  function upsertLocal(o) {
    var list = rows.filter(function (x) { return String(x.id) !== String(o.id); });
    list.unshift(o);
    list.sort(function (a, b) { return String(b.time).localeCompare(String(a.time)); });
    setRows(list);
  }

  // 서버 응답에 목록이 실려 오면 그걸 쓰고, 예전 서버면 한 번 더 불러옴
  function applyServer(r) {
    if (r && r.rows) setRows(r.rows); else refresh();
  }

  function showNote(text) { $('lastNote').textContent = text || ''; }

  function render() {
    if (!rows.length) { $('last').hidden = true; $('hist').hidden = true; return; }
    var l = rows[0];
    $('last').hidden = false;
    $('lastMap').hidden = false;
    $('lastFloor').textContent = label(l);
    $('lastInfo').textContent = l.time + ' · ' + (l.who || '');
    $('lastMap').href = 'https://maps.google.com/?q=' + l.lat + ',' + l.lng;
    renderLastFloors(l);

    var ul = $('histList'); ul.innerHTML = '';
    rows.forEach(function (o) {
      var li = document.createElement('li');
      var link = document.createElement('a');
      link.href = 'https://maps.google.com/?q=' + o.lat + ',' + o.lng;
      link.target = '_blank'; link.rel = 'noopener';
      link.textContent = String(o.time).substr(5, 11) + ' · ' + (o.who || '') + ' · ' + label(o);
      li.appendChild(link);
      ul.appendChild(li);
    });
    $('hist').hidden = false;
  }

  // 가장 최근 기록의 층을 바로 입력/수정 (집 주차로 기록됨) — 누르는 즉시 화면 반영
  function renderLastFloors(l) {
    var box = $('lastFloors'); box.innerHTML = '';
    floorsList().forEach(function (f) {
      var b = document.createElement('button');
      b.textContent = (l.floor === f ? '✓ ' : '') + f;
      if (l.floor !== f) b.className = 'sec';
      b.onclick = function () {
        upsertLocal(Object.assign({}, l, { floor: f, mode: 'home' }));
        showNote('저장 중…');
        sendFloor(l.id, f).then(function () { showNote(''); })
          .catch(function () { showNote('층 저장 실패 – 다시 눌러주세요'); refresh(); });
      };
      box.appendChild(b);
    });
    $('lastFloorBox').hidden = false;
  }

  function refresh() {
    return api({ action: 'history', n: 10 }).then(function (r) {
      if (!r || !r.ok) {
        showNote(r && r.error === 'unauthorized'
          ? '토큰이 서버와 달라요. ⚙ 설정의 토큰과 앱스크립트 속성 TOKEN을 확인하세요.'
          : '서버 응답 오류: ' + ((r && r.error) || '알 수 없음'));
        if (!rows.length) { $('last').hidden = false; $('lastFloor').textContent = '불러오기 실패'; $('lastMap').hidden = true; $('lastFloorBox').hidden = true; }
        return;
      }
      showNote('');
      setRows(r.rows || []);
      if (!rows.length) { $('last').hidden = false; $('lastFloor').textContent = '기록 없음'; $('lastInfo').textContent = '아직 저장된 주차 기록이 없어요.'; $('lastMap').hidden = true; $('lastFloorBox').hidden = true; }
    }).catch(function () {
      showNote(rows.length ? '네트워크 오류 – 폰에 저장된 기록을 보여주는 중' : '네트워크 또는 웹 앱 URL을 확인하세요.');
      if (!rows.length) { $('last').hidden = false; $('lastFloor').textContent = '불러오기 실패'; $('lastMap').hidden = true; $('lastFloorBox').hidden = true; }
    });
  }

  // 층 저장 요청은 순서대로 보냄 (빠르게 여러 번 눌러도 마지막 값이 남도록)
  var chain = Promise.resolve();
  function sendFloor(id, f, after) {
    var key = String(id);
    pending[key] = f;
    function done() { if (pending[key] === f) delete pending[key]; }
    var p = chain.then(function () { return after; }).then(function () {
      return api({ action: 'floor', id: id, floor: f, mode: 'home' });
    }).then(function (r) {
      if (!r || !r.ok) throw new Error('floor');
      done();
      applyServer(r);
      return r;
    }, function (e) { done(); throw e; });
    chain = p.catch(function () {});
    return p;
  }

  // ── 메인 흐름: 위치 → 집 안/밖 판단 → 바로 화면 표시 + 뒤에서 저장 ──
  function run() {
    $('setup').hidden = true;
    $('run').hidden = false;
    $('floorBox').hidden = true;
    $('retry').hidden = true;
    var old = $('manualFloor'); if (old) old.remove();
    $('msg').className = 'big';
    $('msg').textContent = '위치 확인 중…';
    $('sub').textContent = '';

    getPos().then(function (pos) {
      var lat = pos.coords.latitude, lng = pos.coords.longitude;
      var id = String(Date.now());
      var hasHome = S.hlat && S.hlng;
      var rad = +S.rad || 150;
      var d = hasHome ? Math.round(dist(lat, lng, +S.hlat, +S.hlng)) : null;
      var inHome = hasHome && d <= rad;
      // 집 근처면 시간대 규칙의 기본 층을 처음부터 같이 저장 (아무것도 안 눌러도 남음)
      var defFloor = inHome ? ruleFloor(new Date()) : '';
      var rec = { id: id, time: nowStr(), who: S.who || '', lat: lat, lng: lng, floor: defFloor, mode: inHome ? 'home' : 'auto' };
      var chosen = defFloor;
      var saved = false;

      upsertLocal(rec);
      var parkP = api({ action: 'park', id: id, who: rec.who, lat: lat, lng: lng, mode: rec.mode, floor: defFloor })
        .then(function (r) {
          if (!r || !r.ok) throw new Error(r && r.error === 'unauthorized' ? '토큰이 서버와 달라요 (⚙ 설정 확인)' : '서버 저장 실패 (URL/토큰 확인)');
          saved = true;
          applyServer(r);
          status();
          return r;
        });
      parkP.catch(function (e) {
        $('msg').className = 'big';
        $('msg').textContent = '저장 실패';
        $('sub').textContent = (e && e.message) || '네트워크를 확인하세요';
        $('retry').hidden = false;
      });

      function status() {
        if (!$('retry').hidden) return;
        var tail = saved ? '' : ' (저장 중…)';
        if (chosen) {
          $('msg').className = 'big ok';
          $('msg').textContent = '✓ 집 ' + chosen + tail;
          $('sub').textContent = chosen === defFloor && defFloor
            ? '시간대 기본 층으로 저장돼요. 다른 층이면 누르세요.'
            : '다른 층이면 다시 누르세요.';
        } else if (inHome) {
          $('msg').className = 'big';
          $('msg').textContent = '집 근처예요' + tail;
          $('sub').textContent = '층을 선택하세요 (위치는 저장돼요)';
        } else {
          $('msg').className = saved ? 'big ok' : 'big';
          $('msg').textContent = saved ? '✓ 주차 위치 자동 저장' : '주차 위치 저장 중…';
          $('sub').textContent = (hasHome
            ? '집까지 약 ' + d + 'm (집 반경 ' + rad + 'm 밖)'
            : '집 위치가 설정되지 않았어요 (⚙ 설정)') + ' · 정확도 약 ' + Math.round(pos.coords.accuracy) + 'm';
        }
        drawFloors();
      }

      function drawFloors() {
        var box = $('floors'); box.innerHTML = '';
        floorsList().forEach(function (f) {
          var b = document.createElement('button');
          b.textContent = (chosen === f ? '✓ ' : '') + f;
          if (chosen && chosen !== f) b.className = 'sec';
          b.onclick = function () {
            chosen = f;
            upsertLocal(Object.assign({}, rec, { floor: f, mode: 'home' }));
            status();
            sendFloor(id, f, parkP).catch(function () {
              if (!$('retry').hidden) return;
              $('sub').textContent = '층 저장 실패 – 다시 눌러주세요';
            });
          };
          box.appendChild(b);
        });
      }

      if (inHome) {
        $('floorBox').hidden = false;
      } else {
        var m = document.createElement('button');
        m.id = 'manualFloor'; m.className = 'sec'; m.textContent = '🏠 집에 주차했어요 (층 입력)';
        m.onclick = function () { m.remove(); $('floorBox').hidden = false; };
        $('run').insertBefore(m, $('retry'));
      }
      status();
    }).catch(function (e) {
      $('msg').textContent = '실패';
      $('sub').textContent = (e && e.code === 1)
        ? '위치 권한이 거부됐어요. 주소창 자물쇠 → 권한 → 위치 → 허용'
        : ((e && e.message) || '위치를 가져오지 못했어요');
      $('retry').hidden = false;
    });
  }

  // ── 설정 화면 ──
  function openSetup() {
    $('run').hidden = true;
    $('setup').hidden = false;
    $('u').value = S.u || ''; $('t').value = S.t || ''; $('who').value = S.who || '';
    $('fl').value = S.fl || 'B2,B3,B4'; $('rad').value = S.rad || '150';
    $('rule').value = S.rule || '';
    $('homeInfo').textContent = S.hlat ? '집 위치 설정됨' : '집 위치 미설정 (설정 전에는 항상 자동 저장만 됩니다)';
  }
  $('setHome').onclick = function () {
    $('homeInfo').textContent = '위치 확인 중…';
    getPos().then(function (p) {
      S.hlat = p.coords.latitude; S.hlng = p.coords.longitude; save(S);
      $('homeInfo').textContent = '집 위치 설정됨 ✓';
    }).catch(function () { $('homeInfo').textContent = '위치를 가져오지 못했어요 (권한 확인)'; });
  };
  $('save').onclick = function () {
    var rule = $('rule').value.trim();
    if (rule && parseRules(rule).length !== rule.split(',').filter(function (x) { return x.trim(); }).length) {
      alert('기본 층 규칙 형식을 확인하세요.\n예: 0-19:B2  또는  ~19:B2, 19~:B3');
      return;
    }
    S.u = $('u').value.trim(); S.t = $('t').value.trim(); S.who = $('who').value.trim();
    S.fl = $('fl').value.trim(); S.rad = $('rad').value.trim(); S.rule = rule;
    save(S);
    $('setup').hidden = true;
    alert('저장했어요');
    start();
  };

  $('toSetup').onclick = openSetup;
  $('again').onclick = function () {
    if (window.PARK_AUTO || confirm('지금 위치를 새 주차 위치로 기록할까요?')) run();
  };
  $('retry').onclick = run;

  $('ver').textContent = '버전 ' + VERSION;

  function start() {
    if (!S.u || !S.t) { openSetup(); return; }
    render(); // 폰에 기억해 둔 기록을 즉시 표시
    if (linkApplied && S.rule) setTimeout(function () { alert('✓ 기본 층 규칙 적용됨: ' + S.rule); }, 300);
    if (window.PARK_AUTO) run(); // 입력용: 바로 기록 (저장 응답에 최신 목록이 실려 옴)
    else refresh();              // 조회용: 최신 목록만 한 번 불러옴
  }
  start();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register(window.PARK_SW || 'sw.js').catch(function () {});
})();
