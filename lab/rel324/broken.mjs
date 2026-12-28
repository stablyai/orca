/* Step B6: the packaged Bun runtime is missing or bad. The app must still give a usable terminal, on Node. */
import fs from 'node:fs'
import * as d from './drive.mjs'
const { step, must, sleep, run } = d,
  CTL = process.env.APPIMAGE_RUN ? 1 : 0
if (CTL) {
  d.profile()
  d.policy('bun')
  await step(
    'AppImage: the first start unpacks a copy',
    async (n) => {
      await d.start()
      await d.openProject()
      await d.term().waitFor({ timeout: 40000 })
      n.first = d.daemon().list
      await d.until(
        'the copy',
        () =>
          d.sh(
            `find ${d.HOME}/.cache ${d.HOME}/.local ${d.UD} -path '*runtime/bun-aot/orca-runtime' 2>/dev/null | head -1`,
            false
          ),
        180000,
        1000
      )
      await sleep(15000)
      await d.quit()
      d.stopDaemon()
      await d.start()
      await d.openProject()
      await run('true')
      n.second = d.wantArm('bun')
      await d.quit()
      d.stopDaemon()
    },
    { fatal: true }
  )
}
const BIN = CTL
  ? d.sh(
      `find ${d.HOME}/.cache ${d.HOME}/.local ${d.UD} -path '*runtime/bun-aot/orca-runtime' 2>/dev/null | head -1`
    )
  : '/opt/Orca/resources/runtime/bun-aot/orca-runtime'
fs.copyFileSync(BIN, '/tmp/good')
const good = () => {
  fs.rmSync(BIN, { force: true })
  fs.copyFileSync('/tmp/good', BIN)
  fs.chmodSync(BIN, 0o755)
}
const script = (s) => {
  fs.rmSync(BIN, { force: true })
  fs.writeFileSync(BIN, `#!/bin/bash\n${s}\n`)
  fs.chmodSync(BIN, 0o755)
}
const cases = {
  missing: () => fs.rmSync(BIN),
  truncated: () => fs.truncateSync(BIN, 60_000_000),
  empty: () => fs.truncateSync(BIN, 0),
  'one page overwritten': () => {
    const f = fs.openSync(BIN, 'r+')
    fs.writeSync(f, Buffer.alloc(4096 * 64, 0xcc), 0, 4096 * 64, 0x400000)
    fs.closeSync(f)
  },
  'not executable': () => fs.chmodSync(BIN, 0o644),
  'exits at once': () => script('exit 7'),
  'hangs at start': () => script('echo "$$ $*" >> /tmp/hang.txt; exec sleep 600')
}
for (const [name, breakIt] of Object.entries(cases)) {
  if (process.env.ONLY && !name.includes(process.env.ONLY)) {
    continue
  }
  d.sh(
    `pkill -9 -f daemon-entry; pkill -9 -f orca-terminal-host; pkill -9 -x sleep; rm -rf ${d.HOME}/.config ${d.HOME}/run; rm -f /tmp/hang.txt`,
    false
  )
  good()
  d.profile()
  d.policy('bun')
  breakIt()
  await step(`${name}: first start`, async (n) => {
    await d.start()
    await d.openProject()
    await d.term().waitFor({ timeout: 40000 })
    await d.until('a prompt', async () => /\$/.test(await d.screen()), 40000)
    n.promptMs = Date.now() - d.app.at
    n.shell = await run('true', 30000)
    n.daemon = d.daemon().list
    await sleep(1500)
    n.markers = d.markers()
    n.hangs = d.sh('cat /tmp/hang.txt', false).slice(0, 200)
    n.log = d.daemonLines()
    d.keepLogs(name.replaceAll(' ', '-'))
    must(n.daemon.length === 1 && n.daemon[0].kind === 'node', 'not on Node')
    must(n.promptMs < 15000, 'over 15 s')
    if (!/missing|not exec|empty/.test(name)) {
      must(n.markers, 'no marker')
    }
  })
  await step(`${name}: second start does not try it again`, async (n) => {
    d.sh('rm -f /tmp/hang.txt', false)
    await d.quit()
    d.sh('pkill -9 -f daemon-entry; true', false)
    await sleep(500)
    await d.start()
    await d.openProject()
    await d.newTerminal(1500)
    await run('true')
    n.ms = Date.now() - d.app.at
    n.daemon = d.daemon().list
    n.log = d.daemonLines()
    must(n.daemon.length === 1 && n.daemon[0].kind === 'node', 'not on Node')
    must(!n.log.some((l) => /Bun AOT launch failed/.test(l)), 'tried again')
    must(
      !fs.existsSync('/tmp/hang.txt') ||
        !/daemon-entry/.test(fs.readFileSync('/tmp/hang.txt', 'utf8')),
      'started the hanging file again'
    )
  })
  await d.quit().catch(() => {})
}
process.exit(0)
