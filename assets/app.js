/* ねこちょっぷ。問題は data/questions.json、集計の保存先は config.js にある。 */
(function () {
  "use strict";
  var LETTERS = ["a", "b", "c", "d", "e", "f"];
  var app = document.getElementById("app");
  var filterEl = document.getElementById("domain-filter");
  var progressEl = document.getElementById("progress");
  /* 端末に前の index.html が残っている間は、この2つがない。そのときは一覧を出さず、問題だけで動かす */
  var tabsEl = document.getElementById("tabs") || document.createElement("nav");
  var backEl = document.getElementById("back-top") || document.createElement("button");
  var ITEMS = [], BY_ID = {};
  var main = { filter: "all", order: [], pos: 0, answers: {}, firsts: {}, done: false };
  var state = main;           // 解いている回。ふだんは main、間違えた問題を解き直している間だけ別の回になる
  var view = { name: "quiz" };   // quiz 問題 | done 解いた問題 | wrong 間違えた問題 | detail 読み返し | redo 解き直し
  var stats = {};             // 問題ID → { n, correct } | "wait" | "fail"

  /* ---- 小さな道具 ---- */
  function esc(s) {
    return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function pct(c, n) { return n ? Math.round(c * 100 / n) : 0; }
  function safeUrl(u) { return /^https?:\/\//.test(u || "") ? u : ""; }
  function domainLabel(it) { return String(it.domainName || "その他").replace(/^[\u2460-\u2473]\s*/, ""); }
  function shuffle(a) {
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1)), t = a[i];
      a[i] = a[j]; a[j] = t;
    }
    return a;
  }
  var memory = {};
  var store = {               // 端末内の保存。使えない端末では、開いている間だけ覚える
    get: function (k) {
      try { var v = localStorage.getItem("nekochop." + k); if (v !== null) return JSON.parse(v); } catch (e) {}
      return k in memory ? memory[k] : null;
    },
    set: function (k, v) {
      memory[k] = v;
      try { localStorage.setItem("nekochop." + k, JSON.stringify(v)); } catch (e) {}
    }
  };
  var temp = {                // 開いている画面の覚え書き。読み込み直しても同じ画面に戻るため。閉じれば消える
    get: function (k) { try { return JSON.parse(sessionStorage.getItem("nekochop." + k)); } catch (e) { return null; } },
    set: function (k, v) { try { sessionStorage.setItem("nekochop." + k, JSON.stringify(v)); } catch (e) {} }
  };
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    var h = Array.prototype.map.call(b, function (x) { return ("0" + x.toString(16)).slice(-2); }).join("");
    return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
  }
  /* 問題の版。選択肢か正答が変わると別の版になり、古い解答とは混ざらない。
     設問文だけを大きく変えて数え直したいときは、問題データに statsVersion を足す。 */
  function revOf(it) {
    var s = JSON.stringify([it.options, it.answer]), h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return ("0000000" + h.toString(16)).slice(-8) + (it.statsVersion ? "-" + it.statsVersion : "");
  }

  /* ---- 集計の保存先 ---- */
  function supabaseBackend(cfg) {
    if (!cfg || !cfg.url || !cfg.key) return null;
    function rpc(name, body) {
      var ctl = window.AbortController ? new AbortController() : null;
      var timer = setTimeout(function () { if (ctl) ctl.abort(); }, 8000);
      return fetch(cfg.url + "/rest/v1/rpc/" + name, {
        method: "POST",
        headers: { "apikey": cfg.key, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: ctl ? ctl.signal : undefined
      }).then(function (r) {
        clearTimeout(timer);
        if (!r.ok) { var e = new Error("HTTP " + r.status); e.rejected = r.status === 400; throw e; }
        return r.json();
      }, function (e) { clearTimeout(timer); throw e; });
    }
    return {
      submit: function (q, rev, choice, device) {
        return rpc("submit_answer", { p_question_id: q, p_rev: rev, p_choice: choice, p_device: device });
      },
      all: function () { return rpc("question_stats", {}); }
    };
  }
  var backend = window.NEKO_BACKEND || supabaseBackend(window.NEKO_CONFIG);
  var device = store.get("device");
  if (!device) { device = uuid(); store.set("device", device); }

  function key(it) { return it.id + "|" + it.rev; }
  function tallyCounts(it, counts) {      // 選択肢ごとの人数 → 解答者数と正解者数
    var n = 0;
    it.options.forEach(function (_, i) { n += Number(counts[i]) || 0; });
    return { n: n, correct: Number(counts[it.answer]) || 0 };
  }
  /* 送るのは常に「この端末の最初の解答」。届いていなければ足され、届いていれば数字だけが返る */
  function send(it) {
    var first = store.get("first") || {};
    return backend.submit(it.id, it.rev, first[key(it)], device).then(function (r) {
      var sent = store.get("sent") || {};
      sent[key(it)] = 1; store.set("sent", sent);
      return tallyCounts(it, r.counts || {});
    });
  }
  function flush() {                       // 前に送れなかった解答を送り直す
    if (!backend) return;
    var first = store.get("first") || {}, sent = store.get("sent") || {};
    var left = ITEMS.filter(function (it) { return key(it) in first && !sent[key(it)] && stats[it.id] !== "wait"; });
    (function next() {
      var it = left.shift();
      if (it) send(it).then(next, function (e) { if (e && e.rejected) next(); });
    })();
  }
  function record(it, choice) {
    var first = store.get("first") || {}, isFirst = !(key(it) in first);
    if (isFirst) { first[key(it)] = choice; store.set("first", first); state.firsts[it.id] = true; }
    if (!backend) return;
    stats[it.id] = "wait";
    send(it).then(function (t) {
      stats[it.id] = t; paintRates(it); flush();
    }, function () { stats[it.id] = "fail"; paintRates(it); });
  }
  function loadAll(ids) {
    if (!backend) return Promise.resolve();
    return backend.all().then(function (rows) {
      var by = {};
      rows.forEach(function (r) { (by[r.q + "|" + r.rev] = by[r.q + "|" + r.rev] || {})[r.c] = r.n; });
      ids.forEach(function (id) {
        stats[id] = tallyCounts(BY_ID[id], by[key(BY_ID[id])] || {});
      });
    });
  }

  /* ---- 復習 ---- */
  /* 直近の解答。{ "問題ID|版": 選択肢 } を、解いた順に端末の中だけに残す。集計に送るのは first のほうで、これは送らない */
  function remember(it, choice) {
    var last = store.get("last") || {};
    delete last[key(it)]; last[key(it)] = choice;      // 入れ直して、いちばん新しい位置に置く
    store.set("last", last);
  }
  function seedLast() {                    // この機能ができる前に解いた分は、最初の解答と、残っている回から起こす
    if (store.get("last")) return;
    var last = Object.assign({}, store.get("first") || {}), s = store.get("session");
    if (s && s.revs && s.answers) (s.order || []).forEach(function (id) {
      var k = id + "|" + s.revs[id];
      if (typeof s.answers[id] === "number") { delete last[k]; last[k] = s.answers[id]; }
    });
    store.set("last", last);
  }
  /* 今ある問題のうち解いたもの。新しい順。版が変わった問題の古い解答は出さない */
  function solved(name, filter) {
    var last = store.get("last") || {}, by = {};
    ITEMS.forEach(function (it) { by[key(it)] = it; });
    return Object.keys(last).reverse().filter(function (k) { return by[k] && typeof last[k] === "number"; })
      .map(function (k) { return { it: by[k], choice: last[k] }; })
      .filter(function (x) { return (name !== "wrong" || !isCorrect(x.it, x.choice)) && (!filter || filter === "all" || domainLabel(x.it) === filter); });
  }

  /* ---- 採点 ---- */
  function isCorrect(it, chosen) { return chosen === it.answer; }
  function tally() {
    var a = 0, c = 0;
    state.order.forEach(function (id) {
      if (typeof state.answers[id] === "number") { a++; if (isCorrect(BY_ID[id], state.answers[id])) c++; }
    });
    return { answered: a, correct: c };
  }
  function pool(filter) { return ITEMS.filter(function (it) { return filter === "all" || domainLabel(it) === filter; }); }
  function newSession(filter) {
    state = main = { filter: filter, order: shuffle(pool(filter).map(function (it) { return it.id; })), pos: 0, answers: {}, firsts: {}, done: false };
    stats = {};
  }
  function save() {
    var revs = {};
    state.order.forEach(function (id) { revs[id] = BY_ID[id].rev; });
    (state === main ? store : temp).set(state === main ? "session" : "redo",
      { filter: state.filter, order: state.order, pos: state.pos, answers: state.answers, firsts: state.firsts, done: state.done, revs: revs });
  }
  /* 途中から再開する。問題が差し替わったり増えたりしていたら、変わっていない問題の解答は残し、残りを後ろに並べる */
  function restore() {
    var s = store.get("session");
    if (!s || !Array.isArray(s.order) || !s.order.length || !s.revs) return false;
    var ids = pool(s.filter).map(function (it) { return it.id; }), old = s.answers || {}, firsts = s.firsts || {};
    if (!ids.length) return false;
    function same(id) { return ids.indexOf(id) >= 0 && BY_ID[id].rev === s.revs[id]; }
    if (s.order.length === ids.length && s.order.every(same)) {
      state = main = { filter: s.filter, order: s.order, pos: Math.min(s.pos | 0, s.order.length - 1), answers: old, firsts: firsts, done: !!s.done };
      return true;
    }
    if (s.done) return false;                  // 解き終わった後に変わっていたら、最初から
    var kept = s.order.filter(function (id) { return same(id) && typeof old[id] === "number"; });
    var open = s.order.filter(function (id) { return ids.indexOf(id) >= 0 && typeof old[id] !== "number"; });
    var redo = s.order.filter(function (id) { return ids.indexOf(id) >= 0 && kept.indexOf(id) < 0 && open.indexOf(id) < 0; });
    var added = shuffle(ids.filter(function (id) { return s.order.indexOf(id) < 0; }));
    var next = { filter: s.filter, order: kept.concat(open, redo, added), pos: 0, answers: {}, firsts: {}, done: false };
    kept.forEach(function (id) { next.answers[id] = old[id]; if (firsts[id]) next.firsts[id] = true; });
    next.pos = Math.min(kept.length - (kept.indexOf(s.order[s.pos]) >= 0 ? 1 : 0), next.order.length - 1);
    state = main = next;
    return true;
  }
  /* 読み込み直したときに、見ていた画面へ戻る。戻れないときは問題の画面のまま */
  function restoreView() {
    var v = temp.get("view"), s = temp.get("redo");
    if (!v || !v.name || v.name === "quiz") return;
    if (v.name === "redo") {
      if (!s || !s.revs || !(s.order || []).length || !s.order.every(function (id) { return BY_ID[id] && BY_ID[id].rev === s.revs[id]; })) return;
      state = { filter: s.filter, order: s.order, pos: s.pos | 0, answers: s.answers || {}, firsts: {}, done: !!s.done };
    } else if (v.name === "detail") {
      if (!solved().some(function (x) { return x.it.id === v.id; })) return;
    } else if (!solved(v.name).length) return;
    view = v;
  }

  /* ---- 画面 ---- */
  function rateRow(cls, name, sub, value) {   // value が文字なら、数字の代わりにそのまま出す
    var num = typeof value === "number";
    return '<div class="rate ' + cls + '"><div class="rate-h"><p class="rate-n">' + name + (sub ? ' <span>' + sub + '</span>' : '') + '</p>' +
      (num ? '<p class="rate-v">' + value + '<small>%</small></p>' : '<p class="rate-w">' + value + '</p>') + '</div>' +
      (num ? '<div class="track"><i data-w="' + value + '"></i></div>' : '') + '</div>';
  }
  function people(n) { return (backend.sample ? "見本 " : "") + n + "人"; }
  function everyoneRow(it) {
    var t = stats[it.id];
    if (!backend) return "";
    if (t === "wait") return rateRow("all", "みんな", "", "…");
    if (!t || t === "fail") return rateRow("all", "みんな", "", "つながりません");
    return t.n ? rateRow("all", "みんな", people(t.n), pct(t.correct, t.n)) : rateRow("all", "みんな", "0人", "");
  }
  function aiRow(it) { return typeof it.predictedPct === "number" ? rateRow("ai", "AIの予想", "", it.predictedPct) : ""; }
  function paintBars(root) {
    var bars = root.querySelectorAll("[data-w]");
    requestAnimationFrame(function () { Array.prototype.forEach.call(bars, function (b) { b.style.width = b.getAttribute("data-w") + "%"; }); });
  }
  function paintRates(it) {
    var el = document.getElementById("rates");
    if (el && el.getAttribute("data-id") === it.id) { el.innerHTML = everyoneRow(it) + aiRow(it); paintBars(el); }
  }

  function refHtml(r) {
    var l = [];
    if (r.pmid) l.push('<a href="https://pubmed.ncbi.nlm.nih.gov/' + esc(r.pmid) + '/" target="_blank" rel="noopener">PMID ' + esc(r.pmid) + '</a>');
    if (r.doi) l.push('<a href="https://doi.org/' + esc(r.doi) + '" target="_blank" rel="noopener">DOI</a>');
    if (!r.pmid && safeUrl(r.url)) l.push('<a href="' + esc(r.url) + '" target="_blank" rel="noopener">資料を開く</a>');
    return '<li>' + esc(r.t) + (l.length ? '<span class="lk">' + l.join("") + '</span>' : '') + '</li>';
  }
  function evidenceHtml(rows) {
    if (!rows || !rows.length) return "";
    return '<table><thead class="sr"><tr><th class="c1" scope="col">文献</th><th scope="col">要点</th></tr></thead><tbody>' +
      rows.map(function (r) {
        return '<tr><td><span class="src">' + esc(r.src) + '</span><span class="pop">' + esc(r.pop) + '</span>' +
          (r.read === "抄録" ? '<span class="abs">抄録のみ確認</span>' : '') + '</td><td>' + esc(r.finding) + '</td></tr>';
      }).join("") + '</tbody></table>';
  }
  function optionExp(t, i, it) {           // 「a 選択肢：説明」を見出しと説明に分ける
    var head = LETTERS[i] + " " + it.options[i] + "：";
    var body = t.indexOf(head) === 0 ? '<b>' + esc(head.slice(0, -1)) + '</b>' + esc(t.slice(head.length)) : esc(t);
    return '<li' + (i === it.answer ? ' class="right"' : '') + '>' + body + '</li>';
  }
  function li(t) { return '<li>' + esc(t) + '</li>'; }

  function questionHtml(it, chosen, button) {
    var answered = typeof chosen === "number", h = [];
    h.push('<article class="card">' + (it.stem ? '<p class="stem">' + esc(it.stem) + '</p>' : '') + '<p class="ask">' + esc(it.question) + '</p><ul class="opts">');
    it.options.forEach(function (o, i) {
      var cls = "opt", mark = "";
      if (answered && i === it.answer) { cls += " is-correct"; mark = '<span class="m">正答</span>'; }
      else if (answered && i === chosen) { cls += " is-wrong"; mark = '<span class="m">あなた</span>'; }
      h.push('<li><button type="button" class="' + cls + '" data-choice="' + i + '"' + (answered ? ' disabled' : '') + '><span class="k">' +
        LETTERS[i] + '</span><span class="t">' + esc(o) + '</span>' + mark + '</button></li>');
    });
    h.push('</ul>');
    if (answered) {
      var ok = isCorrect(it, chosen), e = it.exp;
      h.push('<p class="verdict ' + (ok ? 'ok' : 'ng') + '" id="verdict" tabindex="-1">' + (ok ? '正解' : '不正解') + '</p>');
      h.push('<section class="rates" id="rates" aria-label="正答率" aria-live="polite" data-id="' + esc(it.id) + '">' + everyoneRow(it) + aiRow(it) + '</section>');
      if (it.status === "要確認") h.push('<p class="flag"><b>要確認の問題です。</b> ' + esc(it.flag) + '</p>');
      h.push('<section class="exp">');
      h.push('<div><h2>解説</h2><p>' + esc(e.summary) + '</p></div>');
      h.push('<div><h2>考え方</h2><ul>' + e.thinking.map(li).join("") + '</ul>' + evidenceHtml(e.evidence) + '</div>');
      h.push('<div><h2>選択肢</h2><ul class="plain">' + e.options.map(function (t, i) { return optionExp(t, i, it); }).join("") + '</ul></div>');
      h.push('<div><h2>要点</h2><ul>' + e.points.map(li).join("") + '</ul>' + (e.note ? '<p class="note">補足：' + esc(e.note) + '</p>' : '') + '</div>');
      h.push('<details class="refs"><summary>文献</summary><ol>' + e.refs.map(refHtml).join("") + '</ol></details>');
      h.push('<p class="meta">' + esc(it.id) + '　' + esc(domainLabel(it)) + '</p></section>');
      h.push(button);
    }
    h.push('</article>');
    return h.join("");
  }

  function mean(a) { return a.length ? Math.round(a.reduce(function (x, y) { return x + y; }, 0) / a.length) : null; }
  function resultHtml() {
    var total = state.order.length, t = tally(), all = [], ai = [];
    state.order.forEach(function (id) {
      var s = stats[id], it = BY_ID[id];
      if (s && s.n) all.push(s.correct * 100 / s.n);
      if (typeof it.predictedPct === "number") ai.push(it.predictedPct);
    });
    var h = ['<article class="card"><p class="score" id="score">' + t.correct + ' / ' + total + '</p>'];
    h.push('<section class="rates" aria-label="正答率">' + rateRow("me", "あなた", "", pct(t.correct, total)));
    if (backend) h.push(rateRow("all", "みんな", "", state.loading ? "…" : all.length ? mean(all) : state.failed ? "つながりません" : ""));
    if (ai.length) h.push(rateRow("ai", "AIの予想", "", mean(ai)));
    h.push('</section><ul class="review">');
    state.order.forEach(function (id, i) {
      var it = BY_ID[id], c = state.answers[id], ok = isCorrect(it, c), s = stats[id];
      h.push('<li><span class="mark ' + (ok ? 'ok' : 'ng') + '">' + (ok ? '○' : '×') + '</span><span class="body"><span class="th">' + esc(it.theme) + '</span>' +
        '<span class="all">' + (s && s.n ? 'みんな ' + pct(s.correct, s.n) + '%（' + people(s.n) + '）　' : '') +
        (typeof it.predictedPct === "number" ? 'AIの予想 ' + it.predictedPct + '%' : '') + (it.status === "要確認" ? '　要確認' : '') + '</span></span></li>');
    });
    h.push('</ul>' + (state === main ? btn("retry-btn", "もう一度") : btn("back-btn", "一覧へ")) + '</article>');
    return h.join("");
  }
  function btn(id, label) { return '<button type="button" class="btn" id="' + id + '">' + label + '</button>'; }

  /* 一覧には設問の書き出しだけを出す。テーマは答えの手がかりになるので出さない */
  function listHtml(rows) {
    return '<section class="card">' + (view.name === "wrong" ? btn("redo-btn", "解き直す") : '') + '<ul class="review rows">' + rows.map(function (x) {
      var ok = isCorrect(x.it, x.choice);
      return '<li><button type="button" class="row" data-open="' + esc(x.it.id) + '"><span class="mark ' + (ok ? 'ok' : 'ng') + '" role="img" aria-label="' + (ok ? '正解' : '不正解') + '">' + (ok ? '○' : '×') +
        '</span><span class="body"><span class="q">' + esc(x.it.stem || x.it.question) + '</span><span class="all">' + esc(domainLabel(x.it)) + '</span></span></button></li>';
    }).join("") + '</ul></section>';
  }
  function fillFilter(items, value) {
    var names = [];
    items.slice().sort(function (a, b) { return a.domain - b.domain; }).forEach(function (it) { if (names.indexOf(domainLabel(it)) < 0) names.push(domainLabel(it)); });
    filterEl.innerHTML = '<option value="all">すべて</option>' + names.map(function (n) {
      return '<option value="' + esc(n) + '">' + esc(n) + '</option>';
    }).join("");
    filterEl.value = names.indexOf(value) >= 0 ? value : "all";
    return filterEl.value;
  }
  function paintTabs() {                   // 1問も解いていない人には出さない
    var on = view.from || view.name, wrong = solved("wrong").length, all = solved().length;
    tabsEl.hidden = !all;
    tabsEl.innerHTML = [["quiz", "問題", ""], ["done", "解いた問題", all], ["wrong", "間違えた問題", wrong]].map(function (t) {
      return '<button type="button" data-tab="' + t[0] + '"' + (t[0] === on ? ' aria-current="page"' : '') + (t[0] === "wrong" && !wrong ? ' disabled' : '') + '>' +
        t[1] + (t[2] === "" ? '' : ' <span>' + t[2] + '</span>') + '</button>';
    }).join("");
  }

  function render() {
    var inside = !!view.from;              // 一覧から開いた画面。分野の代わりに、一覧へ戻るボタンを出す
    paintTabs();
    filterEl.hidden = inside; backEl.hidden = !inside;
    if (view.name === "done" || view.name === "wrong") {
      var every = solved(view.name), rows;
      view.filter = fillFilter(every.map(function (x) { return x.it; }), view.filter);
      rows = solved(view.name, view.filter);
      app.innerHTML = listHtml(rows);
      progressEl.textContent = rows.length + "問" + (view.name === "done" ? "　正答率 " + pct(rows.filter(function (x) { return isCorrect(x.it, x.choice); }).length, rows.length) + "%" : "");
    } else if (view.name === "detail") {
      var one = solved().filter(function (x) { return x.it.id === view.id; })[0];
      app.innerHTML = questionHtml(one.it, one.choice, btn("back-btn", "一覧へ"));
      progressEl.textContent = "";
      paintBars(app);
    } else renderRun();
    temp.set("view", view);
  }
  function renderRun() {
    var total = state.order.length, t = tally();
    if (state === main) fillFilter(ITEMS, state.filter);
    if (state.done) {
      app.innerHTML = resultHtml();
      progressEl.textContent = "";
    } else {
      var id = state.order[state.pos];
      app.innerHTML = questionHtml(BY_ID[id], state.answers[id], btn("next-btn", state.pos + 1 < total ? "次へ" : "結果"));
      progressEl.textContent = (state.pos + 1) + " / " + total + (t.answered ? "　正答率 " + pct(t.correct, t.answered) + "%" : "");
    }
    paintBars(app);
    save();
  }
  function showResult() {
    state.done = true; state.loading = !!backend; state.failed = false;
    render();
    if (!backend) return;
    var mine = state;
    loadAll(state.order).then(function () { mine.loading = false; }, function () { mine.loading = false; mine.failed = true; })
      .then(function () { if (state === mine && state.done && (view.name === "quiz" || view.name === "redo")) render(); });
  }
  function resume() {                      // 今の回の続きを出す。解答済みの問題なら、人数も取り直す
    if (state.done) { showResult(); return; }
    var cur = BY_ID[state.order[state.pos]];
    if (backend && typeof state.answers[cur.id] === "number" && !(stats[cur.id] && stats[cur.id].n)) record(cur, state.answers[cur.id]);
    render();
  }

  /* ---- 画面の行き来 ---- */
  function go(name) {
    state = main; view = { name: name };
    if (name === "quiz") resume(); else render();
    window.scrollTo(0, 0);
  }
  function enter(next) {                   // 一覧から中へ。端末の「戻る」でも一覧に戻れるようにする
    next.from = view.name; next.filter = view.filter; next.y = window.pageYOffset || 0;
    view = next;
    try { history.pushState({ nekochop: 1 }, ""); } catch (e) {}
  }
  function showDetail() {
    var it = BY_ID[view.id];
    if (backend && !(stats[it.id] && stats[it.id].n)) {
      stats[it.id] = "wait";
      loadAll([it.id]).catch(function () { stats[it.id] = "fail"; }).then(function () { paintRates(it); });
    }
    render();
  }
  function toList() {
    var y = view.y || 0, name = view.from;
    if (!solved(name).length) { name = "done"; y = 0; }
    state = main; view = { name: name, filter: view.filter };
    render(); window.scrollTo(0, y);
  }
  function leave() {
    var v = view;
    if (!history.state || !history.state.nekochop) { toList(); return; }
    history.back();
    setTimeout(function () { if (view === v) toList(); }, 400);     // 「戻る」が効かない場所で開かれているとき
  }
  window.addEventListener("popstate", function () { if (view.from) toList(); });
  backEl.addEventListener("click", leave);
  tabsEl.addEventListener("click", function (ev) {
    var b = ev.target.closest("button");
    if (!b || b.disabled) return;
    go(b.getAttribute("data-tab"));
    var now = tabsEl.querySelector("[aria-current]");
    if (now) now.focus({ preventScroll: true });
  });

  app.addEventListener("click", function (ev) {
    var b = ev.target.closest("button");
    if (!b || b.disabled) return;
    if (b.hasAttribute("data-choice")) {
      var it = BY_ID[state.order[state.pos]], c = Number(b.getAttribute("data-choice"));
      if (typeof state.answers[it.id] === "number") return;
      state.answers[it.id] = c;
      remember(it, c);
      record(it, c);
      render();
      var v = document.getElementById("verdict"), o = app.querySelector('[data-choice="' + c + '"]');
      v.focus({ preventScroll: true });
      if (o.scrollIntoView) o.scrollIntoView({ block: "center" });
    } else if (b.id === "next-btn") {
      if (state.pos + 1 < state.order.length) { state.pos++; render(); } else showResult();
      window.scrollTo(0, 0);
    } else if (b.id === "retry-btn") {
      newSession(state.filter); render(); window.scrollTo(0, 0);
    } else if (b.hasAttribute("data-open")) {
      enter({ name: "detail", id: b.getAttribute("data-open") }); showDetail(); window.scrollTo(0, 0);
    } else if (b.id === "redo-btn") {
      var ids = solved("wrong", view.filter).map(function (x) { return x.it.id; });
      enter({ name: "redo" });
      state = { filter: view.filter, order: shuffle(ids), pos: 0, answers: {}, firsts: {}, done: false };
      render(); window.scrollTo(0, 0);
    } else if (b.id === "back-btn") leave();
  });
  filterEl.addEventListener("change", function () {
    if (view.name === "quiz") newSession(filterEl.value); else view.filter = filterEl.value;   // 一覧では絞り込むだけ。解いている回は変えない
    render();
  });

  function start(items) {
    ITEMS = items; BY_ID = {};
    ITEMS.forEach(function (it) { it.rev = revOf(it); BY_ID[it.id] = it; });
    seedLast();
    if (!restore()) newSession("all");
    save();
    restoreView();
    if (view.name === "detail") showDetail(); else if (view.name === "quiz" || view.name === "redo") resume(); else render();
    flush();
  }
  /* ホーム画面に追加して開いたときは、端末の空きが減っても記録を消さないよう頼む（確認の画面が出る端末があるので、ふだんは頼まない） */
  var alone = navigator.standalone || (window.matchMedia && matchMedia("(display-mode: standalone)").matches);
  if (alone && navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});

  fetch("data/questions.json", { cache: "no-cache" }).then(function (r) {
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.json();
  }).then(start).catch(function () {
    app.innerHTML = '<p class="card">読み込めませんでした</p>';
  });
})();
