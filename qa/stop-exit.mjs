// what wsl.exe returns when its distro is stopped under it; no Orca involved
import { spawn } from 'node:child_process'
import { mkdirSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'
const D = 'qarun', OUT = process.env.QA_OUT ?? '.', env = { WSL_UTF8: '1' }
for (const k of ['SystemRoot', 'windir', 'SystemDrive', 'PATH', 'Path', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'ProgramFiles', 'ProgramData', 'ComSpec']) if (process.env[k]) env[k] = process.env[k]
mkdirSync(OUT, { recursive: true })
const log = (s) => { const l = `${new Date().toISOString().slice(11, 23)} ${s}`; console.log(l); appendFileSync(join(OUT, 'log.txt'), l + '\n') }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const start = (args, stdin = 'ignore') => {
  const t0 = Date.now(), o = [], e = [], k = spawn('wsl.exe', args, { env, windowsHide: true, stdio: [stdin, 'pipe', 'pipe'] })
  k.stdout.on('data', (b) => o.push(b)); k.stderr.on('data', (b) => e.push(b))
  const txt = (l) => { const b = Buffer.concat(l); return { bytes: b.length, text: b.toString('utf8').slice(0, 600), hex: b.subarray(0, 24).toString('hex') } }
  const end = new Promise((r) => { k.on('error', (x) => r({ error: x.message })); k.on('close', (code, signal) => r({ code, codeHex: code === null ? null : '0x' + (code >>> 0).toString(16), signal, ms: Date.now() - t0, stdout: txt(o), stderr: txt(e) })) })
  return { t0, end }
}
const wsl = async (...a) => start(a).end
const STOPS = { terminate: ['--terminate', D], shutdown: ['--shutdown'] }
const warm = async () => { await wsl('-d', D, '--exec', 'true'); await sleep(1500) }
async function one(name, how, { delay, cold, script = 'sleep 30', stdin }) {
  if (cold) { await wsl('--terminate', D); await sleep(4000) } else await warm()
  const c = start(['-d', D, '--exec', 'sh', '-c', script], stdin); if (delay) await sleep(delay)
  const s = start(STOPS[how]), at = s.t0 - c.t0; const sr = await s.end
  const r = await Promise.race([c.end, sleep(60000).then(() => 'still there after 60 s')])
  log(`REPORT ${name} | ${how} | stop sent +${at} ms, done +${at + sr.ms} ms (code ${sr.code}) | ${JSON.stringify(r)}`)
}
log('version ' + JSON.stringify((await wsl('--version')).stdout?.text)); log('list ' + JSON.stringify((await wsl('-l', '-v')).stdout?.text))
await warm()
for (const [n, s] of [['exit 0', 'exit 0'], ['exit 7', 'exit 7'], ['kill -9 itself', 'kill -9 $$'], ['output, stderr', 'echo out; echo err >&2; exit 3']]) log(`REPORT control ${n} | ${JSON.stringify(await wsl('-d', D, '--exec', 'sh', '-c', s))}`)
log(`REPORT control unknown distro | ${JSON.stringify(await wsl('-d', 'nosuch', '--exec', 'true'))}`)
for (const how of ['terminate', 'shutdown']) {
  for (let i = 1; i <= 3; i++) await one(`1 running for 4 s #${i}`, how, { delay: 4000 })
  await one('1 running, stdin a pipe', how, { delay: 4000, stdin: 'pipe' })
  await one('1 running, had written output', how, { delay: 4000, script: 'echo out; echo err >&2; sleep 30' })
  for (const delay of [0, 30, 60, 90]) for (let i = 1; i <= 2; i++) await one(`2 distro up, ${delay} ms after the start #${i}`, how, { delay })
  for (const delay of [0, 50, 90, 300, 800]) for (let i = 1; i <= 2; i++) await one(`2 distro was stopped, ${delay} ms after the start #${i}`, how, { delay, cold: true })
}
log('DONE'); process.exit(0)
