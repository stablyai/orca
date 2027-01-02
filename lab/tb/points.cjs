// LAB ONLY. Names fixed steps of the takeover in a built daemon. The file lab-do beside the token says what the new daemon does at one of them: step|die, step|throw, step|hold-die|ms, step|hold-go|ms, step|app (the app dies with it).
const P = `function __pt(n){let t=0;try{const a=process.argv,fs=require('fs'),p=require('path'),T=a[a.indexOf('--token')+1],d=p.dirname(T),f=p.join(d,'lab-do');const note=(m)=>fs.appendFileSync(p.join(d,'lab-points'),JSON.stringify({n:m,at:performance.timeOrigin+performance.now(),pid:process.pid})+'\\n');note(n);
if(n[0]!=='o'&&fs.existsSync(f)){const[s,what,ms]=fs.readFileSync(f,'utf8').split('|');if(s===n){fs.renameSync(f,p.join(d,'lab-did'));fs.writeFileSync(p.join(d,'lab-go'),'');if(ms)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,Number(ms));note('lab: '+what);if(what==='app')process.kill(Number(fs.readFileSync(p.join(d,'lab-app'),'utf8')),'SIGKILL');if(what==='throw')t=1;else if(what!=='hold-go'){process.kill(process.pid,'SIGKILL');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,5000)}}}}catch(e){}if(t)throw new Error('lab: failed after the claim')}
`
const R = `let __rd;function __rec(id,b){try{const fs=require('fs'),p=require('path');if(__rd===undefined){const a=process.argv,d=p.dirname(a[a.indexOf('--token')+1]);__rd=fs.existsSync(p.join(d,'lab-rec'))?d:null}if(__rd)fs.appendFileSync(p.join(__rd,'lab-bytes'),JSON.stringify([performance.timeOrigin+performance.now(),process.pid,id,b.toString('base64')])+'\\n')}catch(e){}}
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
    // A released daemon is only ever the old one here, so it needs no step of the new one.
    if (c !== 1 && process.env.OLD_ONLY && !n.startsWith('old: asks')) {
      continue
    }
    if (c !== 1) {
      throw new Error(`${n}: ${c} places`)
    }
    s = s.replace(re, () => `__pt(${JSON.stringify(n)});`)
  }
  // With the file lab-rec beside the token, every byte the host hands this daemon is kept, per terminal.
  const n = s.split(/handleData\(fgPgid, bytes\) \{/).length - 1
  if (n !== 1) {
    throw new Error(`handleData: ${n} places`)
  }
  s = s.replace(/handleData\(fgPgid, bytes\) \{/, (x) => `${x}__rec(this.handleId, bytes);`)
  return s.replace(/^("use strict";\n)?/, (x) => `${x}${P}${R}__pt('0 starts');\n`)
}
