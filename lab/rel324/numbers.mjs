/* Parts C and D of rule.txt: one session of one arm. */
import fs from 'node:fs'
import * as d from './drive.mjs'
const { step, run, type, must, sleep, log } = d,
  ARM = d.ARM,
  KEY_IDLE = 100,
  KEY_BUSY = 60,
  OUTS = +(process.env.OUTS ?? 40),
  STARTS = +(process.env.STARTS ?? 10)
const promptMs = async () => {
  await d.start()
  await d.openProject.quick()
  await d.until('a prompt', async () => /\$/.test(await d.screen()), 90000, 20)
  return Date.now() - d.app.at
}
const mem = () => {
  const x = d.daemon(),
    ids = new Set(x.list.map((p) => p.pid))
  let grew = true
  while (grew) {
    grew = false
    for (const p of x.all) {
      if (ids.has(p.ppid) && !ids.has(p.pid) && !/\/bash$|seq|yes/.test(p.exe)) {
        ids.add(p.pid)
        grew = true
      }
    }
  }
  for (const h of x.hosts) {
    ids.add(h.pid)
  }
  return {
    daemon: x.list[0]?.mb,
    hosts: x.hosts,
    total: Math.round([...ids].reduce((s, p) => s + d.pss(p), 0) / 102.4) / 10,
    n: ids.size
  }
}
const ticks = () => d.daemon().list[0].ticks * 10
async function key() {
  const wait = d.app.page.evaluate(
    () =>
      new Promise((done) => {
        const rows = [...document.querySelectorAll('.xterm-rows')].find(
          (r) => r.checkVisibility() && r.offsetParent
        )
        let t = 0
        const k = () => (t = performance.now())
        const o = new MutationObserver(() => {
          if (!t) {
            return
          }
          o.disconnect()
          removeEventListener('keydown', k, true)
          done(performance.now() - t)
        })
        addEventListener('keydown', k, true)
        o.observe(rows, { childList: true, subtree: true, characterData: true })
        setTimeout(() => {
          o.disconnect()
          removeEventListener('keydown', k, true)
          done(-1)
        }, 5000)
      })
  )
  await sleep(30)
  await d.app.page.keyboard.press('x')
  const v = Math.round((await wait) * 10) / 10
  await sleep(90)
  return v
}
const judge = (s, id) => {
  const l = s.split('\n').map((x) => x.trimEnd())
  while (l.length && !l.at(-1)) {
    l.pop()
  }
  const at = l.indexOf(`done-${id}-42`)
  if (at < 5) {
    return `marker on line ${at}`
  }
  for (let i = 1; i <= at; i++) {
    if (l[at - i] !== String(1000001 - i)) {
      return `line ${at - i} is ${l[at - i]}`
    }
  }
  return l.length === at + 2 && l.at(-1).endsWith('$') ? '' : `after the marker: ${l.slice(at + 1)}`
}
d.profile()
d.policy(ARM)
d.sh('rm -f /tmp/f[0-9]*x* /tmp/m[a-z0-9]*', false)
await step(
  'starts',
  async (n) => {
    n.usable = []
    n.daemonReady = []
    for (let i = 0; i < STARTS + 1; i++) {
      await d.start()
      await d.openProject.quick()
      await d.until('a prompt', async () => /\$/.test(await d.screen()), 40000, 20)
      const ms = Date.now() - d.app.at
      d.wantArm(ARM)
      const x = d.daemon().list[0],
        pidf = `${d.UD}/daemon/daemon-v75.pid`
      // Not the first: it creates the profile.
      if (i) {
        n.usable.push(ms)
        n.daemonReady.push(
          Math.round(
            fs.statSync(pidf).mtimeMs -
              (Date.now() -
                (+fs.readFileSync('/proc/uptime', 'utf8').split(' ')[0] * 1000 - x.start * 10))
          )
        )
      }
      if (i === STARTS) {
        break
      }
      await d.quit()
      d.stopDaemon()
      await sleep(500)
    }
  },
  { fatal: true }
)
if (process.env.COLD) {
  await step('cold starts with the same profile', async (n) => {
    n.ms = []
    n.window = []
    for (let i = 0; i < +process.env.COLD; i++) {
      await d.quit()
      d.stopDaemon()
      await sleep(500)
      d.sh('sync; echo 3 | sudo tee /proc/sys/vm/drop_caches >/dev/null')
      n.ms.push(await promptMs())
      d.wantArm(ARM)
    }
  })
}
await step('new terminals', async (n) => {
  await d.clear()
  await d.openProject()
  n.ms = []
  for (let i = 0; i < 10; i++) {
    const c = await d.tabs().count(),
      t = Date.now()
    await d.app.page.keyboard.press('Control+t')
    await d.until('tab', async () => (await d.tabs().count()) > c, 10000, 10)
    await d.until('prompt', async () => /\$/.test(await d.screen()), 20000, 10)
    n.ms.push(Date.now() - t)
    await sleep(700)
  }
  for (let i = await d.tabs().count(); i > 5; i--) {
    await type('exit')
    await sleep(900)
  }
  n.left = await d.tabs().count()
  must(n.left === 5, `${n.left} tabs`)
})
await step('memory, idle 60 s with 5 terminals', async (n) => {
  await sleep(60000)
  Object.assign(n, mem())
})
await step('typing, idle', async (n) => {
  await run('clear')
  n.keys = []
  for (let i = 0; i < KEY_IDLE; i++) {
    n.keys.push(await key())
  }
  await d.app.page.keyboard.press('Control+u')
  must(
    n.keys.every((k) => k > 0),
    'a key was never drawn'
  )
})
await step('typing beside a flooding terminal', async (n) => {
  await type('yes flood | head -c 4000000000')
  await sleep(1500)
  await d.pick(0)
  await run('clear')
  n.keys = []
  const c = ticks(),
    t = Date.now()
  for (let i = 0; i < KEY_BUSY; i++) {
    n.keys.push(await key())
  }
  n.daemonCpu = Math.round(((ticks() - c) / (Date.now() - t)) * 100)
  await d.app.page.keyboard.press('Control+u')
  await d.pick(4)
  await d.app.page.keyboard.press('Control+c')
  await sleep(2500)
  n.stopped = await run('true')
  must(
    n.keys.every((k) => k > 0),
    'a key was never drawn'
  )
})
await step(`output: ${OUTS} times a million lines`, async (n) => {
  n.ms = []
  n.bad = []
  const c = ticks()
  n.shell = await d.newTerminal().then(() => run('true'))
  for (let i = 0; i < OUTS; i++) {
    const id = `f${i}x${Date.now().toString(36)}`
    await type(`seq 1 1000000; echo x > /tmp/${id}; echo done-${id}-$((40+2))`, false)
    const t = Date.now()
    await d.app.page.keyboard.press('Enter')
    let froze = false
    try {
      await d.see(new RegExp(`done-${id}-42`), 25000)
    } catch {
      froze = true
    }
    const ms = Date.now() - t
    await sleep(600)
    const wrong = judge(await d.screen(), id)
    if (!froze) {
      n.ms.push(ms)
    }
    if (froze || wrong) {
      const b = {
        at: i,
        froze,
        wrong,
        finished: fs.existsSync(`/tmp/${id}`),
        tail: (await d.screen()).trim().split('\n').slice(-4)
      }
      await d.shot(`bad-${i}`)
      await sleep(5000)
      b.later = judge(await d.screen(), id)
      n.bad.push(b)
      log('BAD', b)
      await d.newTerminal()
    }
  }
  n.cpuMs = ticks() - c
  n.freezes = n.bad.filter((b) => b.froze).length
  must(n.ms.length + n.freezes === OUTS, 'not every repeat was judged')
})
await step('memory, 60 s after the work', async (n) => {
  await sleep(60000)
  Object.assign(n, mem())
})
await step('still the right daemon', async (n) => {
  n.daemon = d.wantArm(ARM)
  if (ARM !== 'bun') {
    n.fast = await d.fastPath(n.daemon.pid)
    must(n.fast === (ARM === 'fast'), `fast path is ${n.fast}`)
  }
  n.markers = d.markers()
  must(!n.markers, n.markers)
})
await d.quit()
d.stopDaemon()
process.exit(0)
