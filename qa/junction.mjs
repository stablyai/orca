// plain Node, no Orca: a junction from a Windows folder into a distro; what works, and which reads start a stopped distro
import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync } from 'node:fs'
const OUT = process.env.QA_OUT; mkdirSync(OUT, { recursive: true })
const env = { ...process.env, WSL_UTF8: '1' }, log = (m) => { const l = `${new Date().toISOString().slice(11, 23)} ${m}`; console.log(l); appendFileSync(`${OUT}/log.txt`, l + '\n') }
const wsl = (...a) => execFileSync('wsl.exe', a, { env, encoding: 'utf8', timeout: 60000 }).trim(), sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const state = () => /qarun\s+(\w+)/.exec(wsl('-l', '-v'))?.[1]
const D = 'C:\\qa-junction', S = `${D}\\skills`, T = '\\\\wsl.localhost\\qarun\\home\\u\\skill'
const js = (code, ms = 60000) => { const t = Date.now(), r = spawnSync(process.execPath, ['-e', `const fs=require('fs');try{const v=(()=>{${code}})();console.log('OK '+JSON.stringify(v))}catch(e){console.log('ERR '+e.code+' '+e.message)}`], { encoding: 'utf8', timeout: ms }); return `${(r.stdout + r.stderr).trim() || 'no answer ' + r.error?.code} (${Date.now() - t} ms)` }
const p = (x) => JSON.stringify(x)
wsl('-d', 'qarun', '-u', 'u', '--', 'bash', '-lc', 'mkdir -p ~/skill/sub && echo hello-skill > ~/skill/SKILL.md && echo deep > ~/skill/sub/x.txt; ls -R ~/skill')
mkdirSync(S, { recursive: true })
log('node ' + process.version + ', state ' + state())
log('create node-junction: ' + js(`fs.symlinkSync(${p(T)},${p(S + '\\nodej')},'junction');return 1`))
log('create node-dirlink: ' + js(`fs.symlinkSync(${p(T)},${p(S + '\\dirl')},'dir');return 1`))
const mk = spawnSync('cmd.exe', ['/d', '/c', 'mklink', '/J', `${S}\\mkj`, T], { encoding: 'utf8' }); log('create mklink /J: ' + (mk.stdout + mk.stderr).trim())
for (const n of ['nodej', 'dirl']) log(`fsutil ${n}: ` + spawnSync('fsutil', ['reparsepoint', 'query', `${S}\\${n}`], { encoding: 'utf8' }).stdout.replace(/\s+/g, ' ').slice(0, 700))
const ops = (l) => ({ 'readdir parent': `return fs.readdirSync(${p(S)})`, 'readdir parent withFileTypes': `return fs.readdirSync(${p(S)},{withFileTypes:true}).map(e=>[e.name,e.isDirectory(),e.isSymbolicLink()])`, lstat: `const s=fs.lstatSync(${p(l)});return [s.isSymbolicLink(),s.isDirectory()]`, readlink: `return fs.readlinkSync(${p(l)})`, realpath: `return fs.realpathSync(${p(l)})`, 'realpath.native': `return fs.realpathSync.native(${p(l)})`, stat: `return fs.statSync(${p(l)}).isDirectory()`, 'readdir through link': `return fs.readdirSync(${p(l)})`, 'read file': `return fs.readFileSync(${p(l + '\\SKILL.md')},'utf8')`, 'read deep file': `return fs.readFileSync(${p(l + '\\sub\\x.txt')},'utf8')` })
const targets = { nodej: `${S}\\nodej`, dirl: `${S}\\dirl`, direct: T }
for (const [n, l] of Object.entries(targets)) for (const [o, c] of Object.entries(ops(l))) { wsl('-d', 'qarun', '--', 'true'); log(`RUNNING ${n} | ${o} | ${state()} | ${js(c)}`) }
for (const [n, l] of Object.entries(targets)) for (const [o, c] of Object.entries(ops(l))) {
  if (n === 'direct' && /parent/.test(o)) continue
  wsl('--terminate', 'qarun'); await sleep(3000); const before = state(), r = js(c), after = state(); await sleep(3000)
  log(`STOPPED ${n} | ${o} | before ${before} | after ${after}, 3 s later ${state()} | ${r}`)
}
log('done')
