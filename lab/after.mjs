/* One session: rest, output, then the renderer's memory over time. CFG: what to do, as JSON. */
import fs from 'node:fs'
import * as d from './drive.mjs'
import * as k from './kind.mjs'
const C = JSON.parse(process.env.CFG),
  { step, type, sleep } = d,
  F = { fatal: true },
  at = () => d.app.page,
  out = (o) => fs.appendFileSync(`${d.OUT}/samples.jsonl`, `${JSON.stringify(o)}\n`)
const renderer = () => {
  const l = d.procs().filter((p) => p.cmd.includes('--type=renderer') && p.exe.includes('.mount_'))
  d.must(l.length === 1, `renderers: ${l.length}`)
  return l[0]
}
const GL = process.env.GPU === '1'
let cdp
const T = Date.now()
async function sample(tag, t) {
  const r = renderer(),
    v = JSON.parse(k.root(`python3 -I ${d.HERE}/vma.py ${r.pid}`).out)
  const heap = await cdp.send('Runtime.getHeapUsage')
  const o = {
    tag,
    t,
    at: Date.now() - T,
    pid: r.pid,
    ticks: r.ticks,
    pss: k.MB(v.total.Pss),
    heap,
    ...v
  }
  out(o)
  d.log(
    'sample',
    tag,
    t,
    o.pss,
    Object.fromEntries(Object.entries(v.kinds).map(([n, x]) => [n, k.MB(x.Pss)])),
    Object.fromEntries(Object.entries(heap).map(([n, x]) => [n, k.MB(x / 1024)]))
  )
}
const rest = async (tag, times) => {
  const t0 = Date.now()
  for (const t of times) {
    await sleep(Math.max(0, t * 1000 - (Date.now() - t0)))
    await sample(tag, t)
  }
}
async function prints(n, notes) {
  for (let i = 0; i < n; i++) {
    const id = `h${Date.now().toString(36)}`
    await d.run('clear')
    await sleep(300)
    await type(`seq 1 1000000; echo done-${id}-$((40+2)); echo 1 > /tmp/${id}`, false)
    const t = Date.now()
    await at().keyboard.press('Enter')
    await (GL
      ? d.until('the end', () => fs.existsSync(`/tmp/${id}`), 60000, 20)
      : d.see(new RegExp(`done-${id}-42`), 60000))
    ;(notes.ms ??= []).push(Date.now() - t)
    await sleep(700)
  }
}
// Key to the next change of the visible rows; nothing to watch with WebGL.
async function key() {
  if (GL) {
    await at().keyboard.press('x')
    await sleep(140)
    return -1
  }
  const wait = at().evaluate(
    () =>
      new Promise((done) => {
        const rows = [...document.querySelectorAll('.xterm-rows')].find(
          (r) => r.checkVisibility() && r.offsetParent
        )
        let t = 0
        const k = () => (t = performance.now()),
          end = (v) => {
            o.disconnect()
            removeEventListener('keydown', k, true)
            done(v)
          }
        const o = new MutationObserver(() => t && end(performance.now() - t))
        addEventListener('keydown', k, true)
        o.observe(rows, { childList: true, subtree: true, characterData: true })
        setTimeout(() => end(-1), 20000)
      })
  )
  await sleep(30)
  await at().keyboard.press('x')
  const v = Math.round((await wait) * 10) / 10
  await sleep(90)
  return v
}
// What a user does after a pause: keys, a new terminal, and closes it.
async function use(n) {
  for (let i = 0; i < 9; i++) {
    ;(n.keys ??= []).push(await key())
  }
  await at().keyboard.press('Control+u')
  const c = await d.tabs().count()
  await d.newTerminal(900)
  await type('exit')
  await d.until('tab gone', async () => (await d.tabs().count()) === c, 20000, 50)
  await d.pick(0)
}
async function flood(n) {
  await d.pick((await d.tabs().count()) - 1)
  await type('yes flood')
  await sleep(1500)
  await d.pick(0)
  await d.run('clear')
  n.keys = []
  for (let i = 0; i < 120; i++) {
    n.keys.push(await key())
  }
  await at().keyboard.press('Control+u')
  await d.pick((await d.tabs().count()) - 1)
  await at().keyboard.press('Control+c')
  await sleep(2500)
  await d.run('true')
  await d.pick(0)
  n.flood = true
}
await step('first run', async (n) => Object.assign(n, await k.firstRun()), F)
await step(
  'session',
  async (n) => {
    n.usable = await k.usable()
    await k.five()
    n.daemon = await d.until('daemon', () => k.right(), 8000)
    n.sha = d.sh(`sha256sum ${process.env.APPFILE}`).slice(0, 64)
    n.canvas = await at().evaluate(() => document.querySelectorAll('.xterm canvas').length)
    n.version = await d.api('window.api.updater.getVersion()')
    d.must(n.sha === process.env.APPSHA, `another app file: ${n.sha}`)
    d.must(n.version === process.env.V, `another app version: ${n.version}`)
    cdp = await at().context().newCDPSession(at())
  },
  F
)
await step('rest', () => rest('rest', C.rest0), F)
for (const [i, act] of C.acts.entries()) {
  const [what, arg] = act.split(':')
  await step(
    `${i} ${act}`,
    async (n) => {
      n.from = Date.now() - T
      const c = k.ticks(),
        r = renderer().ticks
      if (what === 'flood') {
        await flood(n)
      }
      if (what === 'print') {
        await prints(+arg, n)
      }
      if (what === 'keys') {
        for (let j = 0; j < +arg; j++) {
          await at().keyboard.press('x')
          await sleep(100)
        }
      }
      if (what === 'use') {
        await use(n)
      }
      if (what === 'gc') {
        await cdp.send('HeapProfiler.collectGarbage')
      }
      if (what === 'rest') {
        await rest(`${i} rest`, arg.split(',').map(Number))
      }
      n.to = Date.now() - T
      n.service = k.ticks() - c
      n.renderer = (renderer().ticks - r) * 10
    },
    F
  )
}
await step('same app at the end', () => {
  const s = d.sh(`sha256sum ${process.env.APPFILE}`).slice(0, 64)
  d.must(s === process.env.APPSHA, `app file changed: ${s}`)
  k.right()
})
await d.quit()
d.stopDaemon()
process.exit(0)
