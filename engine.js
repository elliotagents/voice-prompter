/* Voice Prompter matching engine. Pure functions, no DOM. Works in browser (window.VPEngine) and node (module.exports). */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.VPEngine = factory();
})(typeof self !== "undefined" ? self : this, function () {
  var ONES = ["zero","one","two","three","four","five","six","seven","eight","nine","ten","eleven","twelve","thirteen","fourteen","fifteen","sixteen","seventeen","eighteen","nineteen","twenty"];
  var ALIAS = { vs: "versus", v: "versus", hodl: "hoddle", hodls: "hoddles", okay: "ok", alright: "alright", gonna: "going", wanna: "want", percent: "percent", pc: "percent", ps5: "playstation", ps: "playstation" };
  var STOP = {};
  ("the a an and or but of to in on at is it its that this you your i im ive id ill we so if as be are was were for with my me do dont not just than then they them there have has had can will would about up out").split(" ").forEach(function (w) { STOP[w] = 1; });

  function normalizeToken(raw) {
    var t = String(raw).toLowerCase().replace(/[\u2019']/g, "").replace(/[^a-z0-9]/g, "");
    if (!t) return "";
    if (/^\d+$/.test(t) && +t <= 20) t = ONES[+t];
    if (ALIAS[t]) t = ALIAS[t];
    return t;
  }

  // Split a spoken transcript into normalized tokens (hyphens and slashes split words).
  function tokenizeSpoken(str) {
    var out = [];
    String(str).split(/[\s\-\u2013\u2014\/]+/).forEach(function (p) {
      var n = normalizeToken(p);
      if (n) out.push(n);
    });
    return out;
  }

  // Build the script model: display words, plus a flat token list mapped back to words.
  function buildScript(text) {
    var words = [];
    var tokens = [];
    var wordTok = [];
    var paras = String(text).replace(/\r/g, "").split("\n");
    var pi = -1;
    for (var li = 0; li < paras.length; li++) {
      var line = paras[li].trim();
      if (!line) continue;
      pi += 1;
      var parts = line.split(/\s+/);
      for (var k = 0; k < parts.length; k++) {
        var wi = words.length;
        words.push({ text: parts[k], para: pi });
        wordTok.push(tokens.length);
        parts[k].split(/[\-\u2013\u2014\/]+/).forEach(function (sub) {
          var n = normalizeToken(sub);
          if (n) tokens.push({ t: n, w: wi });
        });
      }
    }
    return { words: words, tokens: tokens, wordTok: wordTok, paras: pi + 1 };
  }

  function lev(a, b) {
    var m = a.length, n = b.length, i, j;
    if (Math.abs(m - n) > 3) return 9;
    var prev = [], cur = [];
    for (j = 0; j <= n; j++) prev[j] = j;
    for (i = 1; i <= m; i++) {
      cur = [i];
      for (j = 1; j <= n; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1));
      }
      prev = cur;
    }
    return prev[n];
  }

  function soundex(s) {
    var map = { b:1,f:1,p:1,v:1, c:2,g:2,j:2,k:2,q:2,s:2,x:2,z:2, d:3,t:3, l:4, m:5,n:5, r:6 };
    var first = s[0], out = first, last = map[first] || 0;
    for (var i = 1; i < s.length && out.length < 4; i++) {
      var c = map[s[i]] || 0;
      if (c && c !== last) out += c;
      if (s[i] !== "h" && s[i] !== "w") last = c;
    }
    while (out.length < 4) out += "0";
    return out;
  }

  // How well a spoken token matches a script token (0..1). a = spoken, b = script.
  function similarity(a, b) {
    if (a === b) return 1;
    var la = a.length, lb = b.length;
    if (la < 3 || lb < 3) return 0;
    if (a + "s" === b || b + "s" === a) return 0.9;
    if (la >= 4 && lb > la && b.indexOf(a) === 0) return 0.5; // partial word still being recognised
    var m = Math.max(la, lb);
    var d = lev(a, b);
    if (d === 1 && Math.min(la, lb) >= 4) return 0.8;
    if (d === 2 && m >= 7) return 0.65;
    if (Math.min(la, lb) >= 4 && soundex(a) === soundex(b)) return 0.55;
    return 0;
  }

  function weight(t) { return STOP[t] ? 0.4 : 1; }

  var GAP = 0.3;

  /**
   * Find where the speaker is. tail = recent spoken tokens, tokens = script tokens ({t}),
   * pos = index of the next script token we expect. Returns { pos, score, jump } or null (stay put).
   */
  function locate(tailAll, tokens, pos, opts) {
    opts = opts || {};
    var K = Math.min(tailAll.length, opts.tail || 8);
    var n = tokens.length;
    if (K === 0 || n === 0) return null;
    var tail = tailAll.slice(-K);
    var lo = Math.max(0, pos - (opts.back || 16));
    var hi = Math.min(n - 1, pos + (opts.ahead || 40));
    if (hi < lo) return null;
    var m = hi - lo + 1;
    var i, j;
    // sim matrix
    var S = [];
    for (i = 0; i < K; i++) {
      S[i] = [];
      for (j = 0; j < m; j++) {
        var sim = similarity(tail[i], tokens[lo + j].t);
        S[i][j] = sim > 0 ? sim * weight(tokens[lo + j].t) : 0;
      }
    }
    // M[i][j]: best score aligning first i tail tokens with first j script tokens
    var M = [];
    for (i = 0; i <= K; i++) { M[i] = []; for (j = 0; j <= m; j++) M[i][j] = 0; }
    for (i = 1; i <= K; i++) {
      for (j = 1; j <= m; j++) {
        var v = Math.max(M[i - 1][j], M[i][j - 1] - GAP);
        if (S[i - 1][j - 1] > 0) v = Math.max(v, M[i - 1][j - 1] + S[i - 1][j - 1]);
        M[i][j] = v;
      }
    }
    var best = null;
    for (j = 0; j < m; j++) {
      var e = 0;
      for (i = 1; i <= K; i++) {
        if (S[i - 1][j] > 0) {
          var sc = M[i - 1][j] + S[i - 1][j] - (K - i) * 0.04;
          if (sc > e) e = sc;
        }
      }
      if (e <= 0) continue;
      var idx = lo + j;
      var pen = 0.012 * Math.max(0, Math.abs(idx - pos) - 3);
      var net = e - pen;
      if (!best || net > best.net + 1e-9 || (Math.abs(net - best.net) < 1e-9 && Math.abs(idx - pos) < Math.abs(best.idx - pos))) {
        best = { idx: idx, net: net, raw: e };
      }
    }
    if (!best) return null;
    var near = best.idx >= pos - 3 && best.idx <= pos + 8;
    var need = near ? 0.95 : best.idx > pos ? 1.9 : 3.2;
    if (best.net < need) return null;
    var newPos = Math.min(best.idx + 1, n);
    if (best.idx < pos - 3) return { pos: newPos, score: best.net, jump: "back" };
    if (newPos <= pos) return null; // ignore tiny backward wobble
    return { pos: newPos, score: best.net, jump: best.idx > pos + 8 ? "forward" : "near" };
  }

  return { normalizeToken: normalizeToken, tokenizeSpoken: tokenizeSpoken, buildScript: buildScript, similarity: similarity, locate: locate };
});
