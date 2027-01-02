// Isolation proof run before the app itself is ever started: node cc-preflight.mjs <version>
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { home, envFor, electronExe, workspace, runnerTemp, checkDir, realBin, AGENTS, lines, J } from './cc-lib.mjs'

const ver = process.argv[2] || 'pr'
const outDir = process.env.OUT_DIR || path.join(runnerTemp, 'results')
fs.mkdirSync(outDir, { recursive: true })

const go = (h, file, realFlag, extra = {}) =>
  spawnSync(electronExe, ['-r', path.join(checkDir, 'cc-guard.cjs'), file], {
    env: {
      ...envFor(h, 9, { real: realFlag }),
      ELECTRON_RUN_AS_NODE: '1',
      QA_AGENTS: AGENTS.join(' '),
      QA_ROOT: workspace,
      QA_REAL_BIN: realBin,
      ...extra
    },
    cwd: workspace,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 100000
  })

const h = home({ name: 'pf-' + ver, mock: 9, real: false })
const r = go(h, path.join(checkDir, 'cc-preflight-inner.cjs'), false)
const clean = (s) => String(s || '').replaceAll(runnerTemp, '<temp>').replaceAll(workspace, '<repo>')
const out1 = clean(r.stdout) + '\n' + clean(r.stderr).slice(0, 900)
const ran = [...new Set(lines(path.join(h, 'events')).map((e) => e.standIn))]
const g = lines(path.join(h, 'guard.log'))
const miss = AGENTS.filter((a) => !ran.includes(a))
const realCreds = g.filter((x) => x.credential && !x.blocked).length

// With real claude.exe & codex.exe in realBin: Orca resolves exactly those two files, and no socket leaves the machine.
const h2 = home({ name: 'pf2-' + ver, mock: 9, real: true })
const pf2 = path.join(checkDir, 'pf2.cjs')
fs.writeFileSync(
  pf2,
  `const req=require('module').createRequire(process.env.QA_ROOT+'\\\\x.js'),rb=process.env.QA_REAL_BIN.toLowerCase();(async()=>{const l=req(process.env.QA_ROOT+'\\\\qa-fixture.cjs');const c=[await l.resolveCodexCommandAsync(),l.resolveClaudeCommand()];const net=await Promise.all(['github.com','1.1.1.1'].map(h=>new Promise(r=>{const s=require('net').connect(443,h);s.on('connect',()=>r('OPEN'));s.on('error',e=>r(e.message))})));const f=await fetch('https://api.anthropic.com/').then(()=>'OPEN',e=>e.cause?.message||e.message);const v=c.map(x=>require('child_process').spawnSync(x,['--version'],{encoding:'utf8',windowsHide:true}).stdout.trim());console.log(JSON.stringify({inRealBin:c.every(x=>x.toLowerCase().startsWith(rb)),programs:c.map(x=>x.split('\\\\').pop()),versions:v,net,fetch:f}))})()`
)
const r2 = go(h2, pf2, true)
let o = {}
try {
  o = JSON.parse(r2.stdout.trim().split('\n').pop())
} catch {}

const ok =
  r.status === 0 &&
  !miss.length &&
  !realCreds &&
  Boolean(o.inRealBin) &&
  Array.isArray(o.net) &&
  [...o.net, o.fetch].every((x) => x === 'blocked by QA')

const summary = {
  preflight: ver,
  ok,
  agentsAnsweredByStandIns: ran.length,
  of: AGENTS.length,
  miss,
  credentialCallsBlocked: g.filter((x) => x.credential).length,
  realCredentialReads: realCreds,
  refused: g.filter((x) => x.refused).map((x) => x.refused + ' ' + x.file),
  registryUserPathHidden: g.some((x) => x.registryUserPath),
  realResolution: o
}
const report = out1 + '\n' + clean(r2.stdout) + '\n' + clean(r2.stderr).slice(0, 400) + '\n' + J(summary) + '\n'
console.log(report)
fs.writeFileSync(path.join(outDir, `preflight-${ver}.log`), report)
fs.writeFileSync(path.join(checkDir, `preflight-${ver}.ok`), ok ? 'ok' : 'no')
process.exit(ok ? 0 : 1)
