/* ../RULE-app.md, part 2: what people do with an AppImage. SCEN and ARM from the environment; OLD and NEW are AppImages, APPFILE is where the person keeps it. */
import fs from 'node:fs'
import * as d from './drive.mjs'
import * as k from './kind.mjs'
const { step, type, must, sleep } = d,
  { SCEN, ARM, OLD, NEW, APPFILE } = process.env,
  F = { fatal: true }
// As electron-updater does: a new file moved over the old name.
const install = (f) => {
  fs.copyFileSync(f, `${APPFILE}.new`)
  fs.chmodSync(`${APPFILE}.new`, 0o755)
  fs.renameSync(`${APPFILE}.new`, APPFILE)
}
const copyOf = (exe) => exe.replace(/ \(deleted\)$/, '').replace(/\/resources\/.*/, '')
const who = () => d.daemon().list.map((x) => `${x.pid} ${x.exe.replace(d.HOME, '~')}`)
// Two terminals with work: a counter that never stops, and text that must stay on the screen.
const work = async () => {
  await type('i=0; while :; do i=$((i+1)); echo "tick $i"; echo $i > /tmp/tick; sleep 0.2; done')
  await sleep(1500)
  await d.pick(1)
  await type('echo kept-$((40+2)); V=held')
  await d.see(/kept-42/)
  await sleep(1500)
}
/** What is left of that work, seen from outside and on the screen. */
const left = async () => {
  const a = d.tick()
  await sleep(1500)
  const b = d.tick(),
    o = {
      daemons: who(),
      shells: d.pids(),
      tabs: await d.tabs().count(),
      counts: b > a ? 'on' : 'stopped',
      tick: b
    }
  if (o.tabs > 1) {
    await d.pick(1)
    await sleep(1500)
    const s = await d.screen()
    o.text = /kept-42/.test(s)
    o.same = await d.run('echo "shell=$V" > /tmp/held', 8000).then(
      () => d.sh('cat /tmp/held', false),
      () => 'no answer'
    )
    await d.pick(0)
    await sleep(1000)
    const c = (await d.screen()).match(/tick \d+/g) ?? []
    o.shown = [c[0], c.at(-1)]
  }
  return o
}
const works = async () => {
  const n = await d.tabs().count(),
    t = Date.now()
  await d.newTerminal(0)
  await d.until('prompt', async () => /\$/.test(await d.screen()), 30000, 20)
  const ms = Date.now() - t
  await d.run('seq 1 20000 | tail -1', 20000)
  await type('exit')
  await d.until('tab gone', async () => (await d.tabs().count()) === n, 20000, 50)
  return ms
}
const notices = async () =>
  (
    await d.app.page.evaluate(() =>
      [
        ...document.querySelectorAll(
          '[data-sonner-toast], [role=alert], [role=dialog], [role=alertdialog]'
        )
      ]
        .filter((e) => e.checkVisibility())
        .map((e) => e.innerText.slice(0, 300))
    )
  ).filter(Boolean)
const again = async (n, name) => {
  await d.start()
  await d.term().waitFor({ timeout: 60000 })
  await sleep(6000)
  n[`${name} windows`] = await notices()
  await d.clear()
  n[name] = await left()
  n[`${name} works`] = await works()
  n[`${name} notices`] = await notices()
  n[`${name} copies`] = k.copies().map((c) => c.split('/').slice(-2).join('/'))
  n.log = d.daemonLines()
}
d.sh('rm -f /tmp/tick /tmp/held /tmp/m[a-z0-9]*', false)
install(SCEN === 'update' ? OLD : NEW)
await step(`${SCEN}: first run`, async (n) => Object.assign(n, await k.firstRun()), F)
const begin = async (n) => {
  await k.usable()
  await k.five()
  n.daemon = k.right().exe
  await work()
  n.before = await left()
}
if (SCEN === 'update') {
  await step('update: work on the old version', begin, F)
  await step('update: new version installed while terminals run', async (n) => {
    n.was = who()
    await d.quit()
    const a = d.tick()
    install(NEW)
    await sleep(3000)
    n.ranOn = d.tick() - a
    await again(n, 'after')
  })
  await step('update: closed and opened once more', async (n) => {
    await d.quit()
    await again(n, 'later')
  })
  await step('update: a new daemon on the new version', async (n) => {
    await d.quit()
    d.stopDaemon()
    n.ms = await k.usable()
    n.daemon = k.right().exe
    n.markers = d.markers()
    await k.five()
    await work()
    n.before = await left()
  })
  await step('update: back to the old version while terminals run', async (n) => {
    await d.quit()
    install(OLD)
    await sleep(2000)
    await again(n, 'after')
  })
  await step('update: a new daemon on the old version', async (n) => {
    await d.quit()
    d.stopDaemon()
    n.ms = await k.usable()
    n.daemon = k.right().exe
    n.markers = d.markers()
  })
}
if (SCEN === 'cleanup') {
  await step('cleanup: work', begin, F)
  // Worse than Orca's own cleanup, which spares a copy in use: the whole copy goes while the daemon runs from it.
  await step('cleanup: copy deleted under the running daemon', async (n) => {
    const c = copyOf(k.right().exe)
    must(c.includes('/orca/appimage/') && c.startsWith(d.HOME), c)
    fs.rmSync(c, { recursive: true })
    k.dropCaches()
    await sleep(2000)
    n.after = await left()
    n.works = await works()
    await sleep(65000)
    n.rested = await left()
    n.worksRested = await works()
  })
  await step('cleanup: app closed and opened', async (n) => {
    await d.quit()
    await sleep(2000)
    await again(n, 'after')
    n.markers = d.markers()
  })
}
if (SCEN === 'crash') {
  await step('crash: work', begin, F)
  await step('crash: daemon killed by SIGSEGV', async (n) => {
    process.kill(k.right().pid, 'SIGSEGV')
    await sleep(20000)
    n.notices = await notices()
    n.after = await left().catch((e) => e.message)
    await d.shot(`crash-${ARM}`)
    n.works = await works().catch((e) => e.message)
    n.daemons = who()
    n.markers = d.markers()
    n.log = d.daemonLines()
  })
  await step('crash: app closed and opened', async (n) => {
    await d.quit()
    await again(n, 'after')
    n.markers = d.markers()
    k.right('node')
  })
}
if (SCEN === 'damaged') {
  const kept = `${d.HOME}/kept`,
    c = k.copies()[0],
    R = `${c}/resources/runtime/bun-aot/orca-runtime`,
    N = `${c}/resources/node-runtime/bin/node`,
    H = `${c}/resources/bin/orca-terminal-host`
  const cases = {
    'runtime missing': () => fs.rmSync(R),
    'runtime cut in half': () => fs.truncateSync(R, fs.statSync(R).size >> 1),
    'runtime may not run': () => fs.chmodSync(R, 0o644),
    'runtime holds zeros after 1 MB': () => {
      const s = fs.statSync(R).size
      fs.truncateSync(R, 1 << 20)
      fs.truncateSync(R, s)
    },
    'terminal helper missing': () => fs.rmSync(H),
    'terminal helper may not run': () => fs.chmodSync(H, 0o644),
    'Node missing': () => fs.rmSync(N),
    'copy missing': () => fs.rmSync(c, { recursive: true }),
    'no room for a copy': () => {
      fs.rmSync(k.CACHE, { recursive: true })
      fs.writeFileSync(k.CACHE, '')
    }
  }
  if (process.env.RUNTIME && ARM === 'bun') {
    fs.copyFileSync(process.env.RUNTIME, R)
    fs.chmodSync(R, 0o755)
  }
  d.sh(`cp -a ${c} ${kept}`)
  for (const [name, harm] of Object.entries(cases)) {
    await step(`damaged: ${name}`, async (n) => {
      if (d.app.child?.exitCode === null && d.app.child.signalCode === null) {
        await d.quit()
      }
      d.stopDaemon()
      d.sh(
        `rm -rf ${k.CACHE}/* ${d.UD}/runtime/bun-aot-failures; [ -f ${k.CACHE} ] && rm ${k.CACHE}; mkdir -p ${c}; rm -rf ${c}; cp -a ${kept} ${c}`,
        false
      )
      harm()
      n.ms = await k.usable()
      n.daemons = who()
      n.markers = d.markers()
      n.log = d.daemonLines()
      n.works = await works()
      if (name.startsWith('terminal helper')) {
        n.helper = d.sh(`stat -c %a ${H}`, false) || 'missing'
        must(n.helper === (name.endsWith('missing') ? 'missing' : '644'), `helper: ${n.helper}`)
        k.right('node')
      }
      await d.quit()
      d.stopDaemon()
      n.next = await k.usable()
      n.nextDaemons = who()
      n.nextWorks = await works()
      if (name.startsWith('terminal helper')) {
        k.right('node')
      }
      await d.quit()
    })
  }
}
d.stopDaemon()
process.exit(0)
