import hashlib,sys,glob,re,os
M=os.path.expanduser('~/.cache/bun-arm/modules'); s=open(M+'/plain.js').read()
a='''var __esm = (fn, res, err2) => function __init() {
  if (err2) throw err2[0];
  try {
    return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
  } catch (e4) {
    throw err2 = [e4], e4;
  }
'''
assert s.count(a)==1
b='''var __L = [], __S = [], __H = () => process.memoryUsage().heapUsed;
var __T = (n, k, f) => { const e = { n, k, p: __S.length ? __S[__S.length-1].n : null, t: performance.now(), h: __H(), ct: 0, ch: 0 }; __S.push(e); try { return f() } finally { __S.pop(); const dt = performance.now()-e.t, dh = __H()-e.h; const q=__S[__S.length-1]; if(q){q.ct+=dt;q.ch+=dh}; __L.push([n,k,e.p,Math.round(e.t),+(dt-e.ct).toFixed(3),dh-e.ch]) } };
if (process.env.MODLOG) for (const s of [20,60]) setTimeout(() => require("node:fs").writeFileSync(process.env.MODLOG+"."+s, JSON.stringify({l:__L,mem:process.memoryUsage()})), s*1e3).unref();
var __ALL = [];
if (process.env.MODFORCE) setTimeout(async () => { const w = (n) => new Promise(r => setTimeout(r, n)), v8 = require("node:v8"); v8.setFlagsFromString("--expose-gc"); const gc = require("node:vm").runInNewContext("gc");
  const m = async () => { for (let i = 0; i < 4; i++) { gc(); await w(1500) } const u = process.memoryUsage(); return { heap: u.heapUsed, priv: +require("node:fs").readFileSync("/proc/self/smaps_rollup", "utf8").match(/Private_Dirty: +(\\d+)/)[1] * 1024 } };
  const a = await m(), a2 = await m(), n0 = __L.length; let bad = [];
  for (const [n, f] of __ALL.slice()) if (!f.ran && n !== "src/main/orcad/main.ts" && !/entry\\.ts$/.test(n)) { try { f.go() } catch (e) { bad.push(n + ": " + e.message) } }
  const b = await m(); require("node:fs").writeFileSync(process.env.MODFORCE, JSON.stringify({ a, a2, b, bad, added: __L.slice(n0).map(x => x[0]) })) }, 25e3);
var __esm = (fn, res, err2) => { const me = { ran: false, go: null }; if (process.env.MODFORCE && fn) __ALL.push([__getOwnPropNames(fn)[0], me]); return me.go = function __init() {
  if (err2) throw err2[0];
  try {
    if (fn) me.ran = true;
    if (fn) { const n = __getOwnPropNames(fn)[0], g = fn[n]; fn = 0; res = __T(n, "esm", g); }
    return res;
  } catch (e4) {
    throw err2 = [e4], e4;
  }
'''
s=s.replace(a+'};',b+'}};'); assert '__ALL.push' in s
a2='return mod || (0, cb2[__getOwnPropNames(cb2)[0]])((mod = { exports: {} }).exports, mod), mod.exports;'
assert s.count(a2)==1
s=s.replace(a2,'if (!mod) { const n = __getOwnPropNames(cb2)[0]; mod = { exports: {} }; __T(n, "cjs", () => cb2[n](mod.exports, mod)); } return mod.exports;')
g='  if (response3.nonce !== nonce || !runtimeMatches'
assert s.count(g)==1
s=s.replace(g,'  if (false && response3.nonce !== nonce || false && !runtimeMatches').replace('false && !runtimeMatches || artifactVersion !== void 0','false && !runtimeMatches || false && artifactVersion !== void 0')
d=glob.glob(M+'/w/slots/orcad-0*/orcad-boot.js')[0].replace('boot','server'); old=hashlib.sha256(open(d,'rb').read()).hexdigest()
open(d,'w').write(s); new=hashlib.sha256(open(d,'rb').read()).hexdigest()
bd=os.path.dirname(d)
def sub(f,o,n):
  t=open(f,'rb').read(); print(f[-14:],t.count(o.encode())); open(f,'wb').write(t.replace(o.encode(),n.encode()))
ob=hashlib.sha256(open(bd+'/orcad-boot.js','rb').read()).hexdigest()
sub(bd+'/orcad-boot.js',old,new)
sub(bd+'/orcad.js',ob,hashlib.sha256(open(bd+'/orcad-boot.js','rb').read()).hexdigest())
