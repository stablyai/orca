/* ../RULE-app.md: one session of one arm, the whole app. */
import * as d from './drive.mjs'
import * as k from './kind.mjs'
const { step, type, must, sleep } = d,
  F = { fatal: true },
  T = !!process.env.TRIAL,
  S = T ? 0.1 : 1
const at = () => d.app.page
const key = async () => {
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
// What a user does after Orca sat idle: a key, more keys, a new terminal.
const use = async (n) => {
  ;(n.first ??= []).push(await key())
  for (let i = 0; i < 8; i++) {
    ;(n.next ??= []).push(await key())
  }
  await at().keyboard.press('Control+u')
  const c = await d.tabs().count(),
    t = Date.now()
  await at().keyboard.press('Control+t')
  await d.until('tab', async () => (await d.tabs().count()) > c, 30000, 10)
  await d.until('prompt', async () => /\$/.test(await d.screen()), 30000, 10)
  ;(n.terminal ??= []).push(Date.now() - t)
  await sleep(400)
  await type('exit')
  await d.until('tab gone', async () => (await d.tabs().count()) === c, 20000, 50)
  await d.pick(0)
  await sleep(300)
}
const rest = async (n) => {
  const c = k.ticks()
  await sleep(390000 * S)
  n.cpu = k.ticks() - c
  Object.assign(n, k.read())
}
await step(
  'first run',
  async (n) => {
    Object.assign(n, await k.firstRun())
    k.dropCaches()
  },
  F
)
await step(
  'starts',
  async (n) => {
    n.usable = []
    n.ready = []
    for (let i = 0; i < (T ? 2 : 6); i++) {
      if (i) {
        await d.quit()
        d.stopDaemon()
        await sleep(500)
      }
      n.usable.push(await k.usable())
      n.daemon = k.right().exe
      n.ready.push(k.readyMs())
    }
  },
  F
)
await step(
  'session',
  async (n) => {
    await d.quit()
    d.stopDaemon()
    k.dropCaches()
    n.usable = await k.usable()
    await k.five()
    n.daemon = await d.until('daemon', () => k.right(), 8000)
    n.groups = { app: k.cg(d.app.child.pid), daemon: k.cg(n.daemon.pid) }
    must(
      n.groups.app.startsWith(k.U) && n.groups.daemon.startsWith(k.U),
      `outside the group ${JSON.stringify(n.groups)}`
    )
  },
  F
)
await step('rest', rest, F)
await step('first key after the first rest', (n) => use(n))
await step('use after rests', async (n) => {
  for (let i = 0; i < 6; i++) {
    await sleep(90000 * S)
    await use(n)
  }
})
await step('typing beside a flood', async (n) => {
  await d.pick((await d.tabs().count()) - 1)
  await type('yes flood')
  await sleep(1500)
  await d.pick(0)
  await d.run('clear')
  n.keys = []
  for (let i = 0; i < (T ? 20 : 120); i++) {
    n.keys.push(await key())
  }
  await at().keyboard.press('Control+u')
  await d.pick((await d.tabs().count()) - 1)
  await at().keyboard.press('Control+c')
  await sleep(2500)
  await d.run('true')
  await d.pick(0)
})
await step('the same output', async (n) => {
  n.ms = []
  const c = k.ticks()
  for (let i = 0; i < (T ? 2 : 6); i++) {
    const id = `h${Date.now().toString(36)}`
    await d.run('clear')
    await sleep(300)
    await type(`seq 1 1000000; echo done-${id}-$((40+2))`, false)
    const t = Date.now()
    await at().keyboard.press('Enter')
    await d.see(new RegExp(`done-${id}-42`), 60000)
    n.ms.push(Date.now() - t)
    await sleep(700)
  }
  n.cpu = k.ticks() - c
})
await step('rest after use', rest)
await step('first key after it', async (n) => {
  await use(n)
  n.daemon = k.right().exe
})
// After every memory reading of this app run, so those stay as they were.
await step('two more long rests', async (n) => {
  for (let i = 0; i < 2; i++) {
    await sleep(390000 * S)
    await use(n)
  }
  n.daemon = k.right().exe
})
await step(
  'second session',
  async (n) => {
    await d.quit()
    d.stopDaemon()
    k.dropCaches()
    await k.usable()
    await k.five()
    n.daemon = k.right().exe
    await sleep(120000 * S)
  },
  F
)
// The app's own calls, as its Usage and History pages make them.
await step('helpers running', async (n) => {
  const go = () =>
    d.api(
      `Promise.allSettled([window.api.claudeUsage.setEnabled({ enabled: true }).then(() => window.api.claudeUsage.refresh({ force: true })), window.api.codexUsage.setEnabled({ enabled: true }).then(() => window.api.codexUsage.refresh({ force: true })), window.api.aiVault.listSessions({ limit: 200, force: true })]).then((r) => r.map((x) => x.status + ' ' + (x.reason?.message ?? '')))`
    )
  n.calls = await go()
  await sleep(20000)
  await go()
  await sleep(40000)
  Object.assign(n, k.read())
  must(n.runs.filter((r) => /orca-runtime (?!daemon)\S/.test(r)).length >= 2, `helpers: ${n.runs}`)
})
await step('still the right daemon', async (n) => {
  n.daemon = k.right()
  n.markers = d.markers()
  must(!n.markers, n.markers)
  n.build = await d.oneBuild()
})
await d.quit()
d.stopDaemon()
process.exit(0)
