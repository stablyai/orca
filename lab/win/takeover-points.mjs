// LAB ONLY. Names fixed steps of the takeover in the released daemon. A file `lab-die` beside the daemon's token says at which step the new daemon kills itself, once.
import * as fs from 'node:fs'
const P = "function __pt(n){try{const a=process.argv,fs=require('fs'),p=require('path'),d=p.dirname(a[a.indexOf('--token')+1]),f=p.join(d,'lab-die');fs.appendFileSync(p.join(d,'lab-points'),JSON.stringify({n,at:performance.timeOrigin+performance.now(),pid:process.pid})+'\\n');if(n[0]!=='o'&&fs.existsSync(f)&&fs.readFileSync(f,'utf8')===n){fs.renameSync(f,p.join(d,'lab-died'));process.kill(process.pid,'SIGKILL');const e=Date.now()+5000;while(Date.now()<e);}}catch(e){}}\n"
const S = [
  ['old: asks the host to fence', /(?<=\.prepareHandover\()([\w$]+)(?=\))/, (c, x) => `(${c},${x})`],
  ['1 before the claim', /(?=[\w$]+=await [\w$.]+\([\w$]+,\{claimController:!0,handoverId:)/, (c) => c + ','],
  ['2 claimed', /(?=let [\w$]+=new Map\([\w$]+\.initialSessions)/, (c) => c + ';'],
  ['3 adopted', /(?=try\{await [\w$]+\.resumeStream\(\)\})/, (c) => c + ';'],
  ['4 resumed', /(?=return await [\w$.]+\(\)\.catch\([\w$]+=>\{console\.warn\(`\[daemon\] Failed to commit detached)/, (c) => c + ';'],
  ['5 owner written', /(?=await [\w$]+\([\w$]+\),\{importedCount:)/, (c) => c + ','],
  ['6 told to move in', /(?=await [\w$]+\.rebindEndpoint\([\w$]+\),this\.servingVersion=)/, (c) => c + ','],
  ['7 moved in', /(?<=\.rebindEndpoint\([\w$]+\),)(?=this\.servingVersion=)/, (c) => c + ','],
  ['old: retires', /(?<=\()(?=[\w$]+\.stopHostTerminals\(\),)/, (c) => c + ',']
]
export const patch = (file) => {
  let s = fs.readFileSync(file, 'utf8')
  for (const [n, re, put] of S) { const c = [...s.matchAll(new RegExp(re, 'g'))].length; if (c !== 1) throw new Error(`${n}: ${c} places`); s = s.replace(re, (x) => put(`__pt(${JSON.stringify(n)})`, x)) }
  fs.writeFileSync(file, s.replace(/^((?:"use strict"|'use strict'|`use strict`);?\n?)?/, (x) => x + P))
}
if (process.argv[2] === '--file') patch(process.argv[3])
