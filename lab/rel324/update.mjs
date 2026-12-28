/* Step B3: the published 1.4.323 with live terminals, then 1.4.324 put in its place like a package manager does. */
import * as d from './drive.mjs'
const { step, run, type, see, cells, same, must, sleep } = d,
  NEXT = process.env.NEXT ?? '/pkg/324'
const tick = d.tick
const pids = d.pids
const hash = () => d.sh('sha256sum < /opt/Orca/resources/runtime/bun-aot/orca-runtime').slice(0, 12)
const install = process.env.INSTALL ?? `rm -rf /opt/Orca/* && cp -a ${NEXT}/. /opt/Orca/`
const T = {}
let old, before, shells
d.profile()
d.policy(process.env.OLDPOLICY ?? 'node')
await step(
  '1.4.324 with live terminals on Node',
  async (n) => {
    n.runtime = hash()
    must(n.runtime === process.env.RUNTIME_OLD, n.runtime)
    await d.start()
    await d.openProject()
    await d.term().waitFor({ timeout: 30000 })
    await sleep(2500)
    await d.clear()
    await run('export KEEP=fix')
    await run(`clear; python3 ${d.HERE}/fixture.py`)
    T.fixture = 0
    await d.newTerminal()
    T.tui = 1
    await type(`python3 ${d.HERE}/tui.py`)
    await see(/keys=0/)
    await d.newTerminal()
    T.heavy = 2
    await run('export KEEP=heavy; clear; seq 1 100000')
    await d.newTerminal()
    T.counter = 3
    await type('for i in $(seq 1 1000000); do echo $i > /tmp/tick; echo tick $i; sleep 0.2; done')
    await see(/tick 5/)
    before = {}
    for (const k of ['fixture', 'tui', 'heavy']) {
      await d.pick(T[k])
      await sleep(700)
      before[k] = await cells()
    }
    shells = pids()
    old = d.wantArm('node')
    n.daemon = old
    n.hosts = d.daemon().hosts
  },
  { fatal: true }
)
if (process.env.LIVE) {
  await step('files replaced while the app is open', async (n) => {
    d.sh(install)
    await sleep(3000)
    n.daemon = d.brief()
    await d.pick(T.fixture)
    n.shell = await run('true')
    // This step's own command is on the screen now, so the picture to compare with is taken after it.
    await sleep(700)
    before.fixture = await cells()
  })
}
await step('update and reopen: terminals survive', async (n) => {
  const t0 = tick()
  await d.quit()
  if (!process.env.LIVE) {
    d.sh(install)
  }
  n.runtime = hash()
  must(n.runtime === process.env.RUNTIME_NEW, n.runtime)
  d.policy(d.ARM)
  await sleep(2000)
  await d.start()
  await d.openProject()
  await d.term().waitFor({ timeout: 40000 })
  await sleep(6000)
  await d.clear()
  n.version = await d.api('window.api.updater?.getVersion?.() ?? null').catch(() => null)
  n.log = d.daemonLines()
  n.daemon = d.daemon().list
  n.hosts = d.daemon().hosts
  n.was = old.pid
  n.markers = d.markers()
  n.ticks = tick() - t0
  must(tick() > t0 + 10, 'counter stopped')
  must(pids() === shells, `shells ${shells} / ${pids()}`)
  const after = {}
  for (const k of ['fixture', 'tui', 'heavy']) {
    await d.pick(T[k])
    await sleep(900)
    after[k] = await cells()
  }
  d.save('update-before', before)
  d.save('update-after', after)
  n.diff = Object.fromEntries(
    Object.keys(after)
      .map((k) => [k, same(before[k], after[k])])
      .filter((x) => x[1])
  )
  await d.pick(T.fixture)
  must((await run('true')).split(':')[1] === 'fix', 'other shell')
  await d.pick(T.tui)
  await type('xy', false)
  await see(/keys=2/)
  await d.pick(T.counter)
  await see(new RegExp(`tick ${Math.floor(tick() / 10)}\\d`))
  must(!Object.keys(n.diff).length, `contents differ: ${JSON.stringify(n.diff).slice(0, 700)}`)
})
await step('a new terminal after the update', async (n) => {
  await d.newTerminal(2500)
  T.fresh = 4
  n.shell = await run('export KEEP=fresh')
  await run('seq 1 100000')
  n.daemon = d.daemon().list
  n.log = d.daemonLines()
})
await step('quit and reopen again', async (n) => {
  const s = pids()
  await d.quit()
  await sleep(2000)
  await d.start()
  await d.openProject()
  await sleep(6000)
  n.daemon = d.daemon().list
  n.log = d.daemonLines()
  must(pids() === s, `shells ${s} / ${pids()}`)
  await d.pick(T.fixture)
  n.a = await run('true')
  must(n.a.split(':')[1] === 'fix', 'other shell')
  await d.pick(T.fresh)
  n.b = await run('true')
  must(n.b.split(':')[1] === 'fresh', 'other shell')
})
await step('all terminals closed, quit, reopen: the daemon follows the switch', async (n) => {
  await d.pick(T.tui)
  await type('q', false)
  await d.pick(T.counter)
  await d.app.page.keyboard.press('Control+c')
  await sleep(500)
  for (let i = await d.tabs().count(); i > 0; i--) {
    await d.tabs().first().click()
    await sleep(200)
    await type('exit')
    await sleep(700)
  }
  n.left = pids()
  await d.quit()
  await sleep(3000)
  await d.start()
  await d.openProject()
  await sleep(3000)
  if (!(await d.tabs().count())) {
    await d.newTerminal(2500)
  }
  n.shell = await run('true')
  n.daemon = d.daemon().list
  n.log = d.daemonLines()
  d.wantArm(d.ARM)
})
await d.quit()
process.exit(0)
