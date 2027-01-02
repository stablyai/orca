// LAB ONLY. Names fixed steps of the takeover in a built daemon. The file lab-do beside the token says what the new daemon does at one of them: step|die, step|throw, step|hold-die|ms, step|hold-go|ms, step|app (the app dies with it).
const P = `function __pt(n){let t=0;try{const a=process.argv,fs=require('fs'),p=require('path'),T=a[a.indexOf('--token')+1],d=p.dirname(T),f=p.join(d,'lab-do');const note=(m)=>fs.appendFileSync(p.join(d,'lab-points'),JSON.stringify({n:m,at:performance.timeOrigin+performance.now(),pid:process.pid})+'\\n');note(n);
if(n[0]!=='o'&&/^\\.ho-|v78/.test(p.basename(T))&&fs.existsSync(f)){const[s,what,ms]=fs.readFileSync(f,'utf8').split('|');if(s===n){fs.renameSync(f,p.join(d,'lab-did'));fs.writeFileSync(p.join(d,'lab-go'),'');if(ms)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,Number(ms));note('lab: '+what);if(what==='app')process.kill(Number(fs.readFileSync(p.join(d,'lab-app'),'utf8')),'SIGKILL');if(what==='throw')t=1;else if(what!=='hold-go'){process.kill(process.pid,'SIGKILL');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,5000)}}}}catch(e){}if(t)throw new Error('lab: failed after the claim')}
`
const S = [
  ['old: asks the host to fence', /(?=(?:const|let) fenced = await rustClient\.prepareHandover\()/],
  ['1 before the claim', /(?=rustClient\d* = await adoptSharedRustPtyHostClient\()/],
  ['2 claimed', /(?=(?:const|let) liveById = new Map\(rustClient)/],
  ['3 adopted', /(?=try \{\s*await rustClient\.resumeStream\(\))/],
  ['4 resumed', /(?=await commitDetachedRustPtyHostOwnership\()/],
  ['5 owner written', /(?=await removeExportedBundle\(bundlePath\);\s*return \{ importedCount)/],
  ['6 told to move in', /(?=await ctx\.rebindEndpoint\(payload\))/],
  ['7 moved in', /(?=this\.servingVersion = protocolVersion\d*;\s*if \(this\.movingAside\))/],
  ['old: retires', /(?=ctx\.stopHostTerminals\(\);\s*detachTerminalHostSessionsForHandover)/]
]
module.exports = (s) => {
  for (const [n, re] of S) {
    const c = s.split(re).length - 1
    if (c !== 1) {
      throw new Error(`${n}: ${c} places`)
    }
    s = s.replace(re, () => `__pt(${JSON.stringify(n)});`)
  }
  return s.replace(/^("use strict";\n)?/, (x) => x + P)
}
