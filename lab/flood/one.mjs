/* oxlint-disable curly, no-unused-vars, prefer-template -- throwaway measuring code, kept equal to the locally checked version */
// one.mjs <name> <node|bun> <rate> <delay> <visible|reveal>
import { spawn } from 'node:child_process'
import { rmSync } from 'node:fs'
const [name, rt, rate, delay, scen = 'visible'] = process.argv.slice(2)
const SECS = process.env.SECS ?? '8',
  D = import.meta.dirname
const BUN = process.env.BUN_EXE
const id = `${process.pid}`,
  A = `/tmp/fl-a-${id}`,
  S = `/tmp/fl-s-${id}`
const env = { ...process.env, DELAY: delay, SCEN: scen, SECS, LAST: '0' }
const line = (p, re) =>
  new Promise((r, j) => {
    let b = ''
    p.stdout.on('data', (d) => {
      b += d
      for (const l of b.split('\n').slice(0, -1)) if (re.test(l)) r(l)
    })
    p.on('exit', (c) => j(new Error('exit ' + c + ' ' + b.slice(-300))))
  })
const kids = []
const run = (c, a) => {
  const p = spawn(c, a, { env, stdio: ['pipe', 'pipe', 'pipe'] })
  p.err = ''
  p.stderr.on('data', (d) => {
    p.err += d
    if (process.env.TRACE) process.stderr.write(d)
  })
  kids.push(p)
  return p
}
try {
  const app = run('node', ['-r', D + '/pre.cjs', `${D}/app-${name}.cjs`, A])
  await line(app, /ready/)
  const py = run('python3', ['-I', D + '/flood.py', S, rate, SECS])
  await line(py, /ready/)
  const srv = run(rt === 'bun' ? BUN : 'node', [`${D}/srv-${name}.mjs`, S, A])
  await line(srv, /^up/).catch((e) => {
    throw new Error(e.message + srv.err.slice(0, 800))
  })
  await new Promise((r) => setTimeout(r, 700))
  const ar = line(app, /^\{/),
    sr = line(srv, /^\{/),
    pr = line(py, /^\d/)
  app.stdin.write('go\n')
  py.stdin.write('go\n')
  sr.catch(() => {})
  pr.catch(() => {})
  const a = JSON.parse(await ar),
    s = JSON.parse(await sr),
    [last, sent] = (await pr).split(' ').map(Number)
  console.log(
    JSON.stringify({
      name,
      rt,
      rate: +rate,
      delay: +delay,
      scen,
      got: +(s.fed / 1e6 / +SECS).toFixed(1),
      pictures: s.pictures,
      cpu: s.cpu,
      srvWorst: s.worst,
      extra: s.extra,
      sentKB: Math.round(s.sent / 1000),
      maxQueuedKB: Math.round(s.maxQueued / 1000),
      ...a,
      right: a.endLine === last,
      completeMs: a.wholes.find(([, w]) => w === last)?.[0] ?? null
    })
  )
} catch (e) {
  console.log(
    JSON.stringify({
      name,
      rt,
      rate,
      delay,
      scen,
      fail: String(e.message).slice(0, 600),
      err: kids.map((k) => k.err.slice(0, 900))
    })
  )
}
for (const k of kids)
  try {
    k.kill('SIGKILL')
  } catch {}
rmSync(A, { force: true })
rmSync(S, { force: true })
process.exit(0)
