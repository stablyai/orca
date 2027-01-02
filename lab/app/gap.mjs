/* How long from the start of the 60 s gate to the daemon launcher, in the real app. Hint, no verdict. */
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import * as d from './drive.mjs'
import * as k from './kind.mjs'
const { sh, sleep } = d,
  DISK = process.env.DISK,
  UNIT = `user@${process.getuid()}.service`
const limit = (n) => {
  const r = spawnSync(
    'sudo',
    [
      'systemctl',
      'set-property',
      '--runtime',
      UNIT,
      `IOReadIOPSMax=${n ? `/dev/${DISK} ${n}` : ''}`,
      `IOReadBandwidthMax=${n ? `/dev/${DISK} 100M` : ''}`
    ],
    { encoding: 'utf8' }
  )
  d.must(r.status === 0, `limit: ${r.stderr}`)
}
const main = () =>
  d.procs().find((p) => p.exe.endsWith('/orca-ide') && !/--type=|daemon-entry/.test(p.cmd))
const marks = () =>
  Object.fromEntries(
    fs
      .readFileSync(`${d.OUT}/app-${d.app.n}.log`, 'utf8')
      .split('\n')
      .map((l) => /^\[startup\] (\S+) t=(\d+)/.exec(l))
      .filter(Boolean)
      .toReversed()
      .map((m) => [m[1], +m[2]])
  )
const end = async () => {
  sh('pkill -9 -x orca-ide', false)
  await sleep(1000)
  d.stopDaemon()
  await sleep(1500)
}
d.profile()
d.policy('node')
await d.start()
await d.openProject.quick()
await d.until('the copy', () => k.copies().length > 0, 240000, 500)
await d.newTerminal()
await sleep(3000)
await d.quit()
d.stopDaemon()
const plan = [
  ['memory', 0, 5],
  ['disk', 0, 5],
  ['disk', 100, 4],
  ['disk', 50, 4],
  ['disk', 25, 3]
].flatMap(([files, reads, n]) => Array.from({ length: n }, () => [files, reads]))
for (const [files, reads] of plan) {
  if (files === 'disk') {
    k.dropCaches()
  }
  limit(reads)
  const begun = Date.now(),
    started = d.start({ foreground: false }).catch((e) => String(e.message).slice(0, 80))
  let m = {},
    spawned = null
  while (Date.now() - begun < 420000) {
    await sleep(100)
    try {
      m = marks()
    } catch {
      continue
    }
    const a = main(),
      b = d.daemon().list[0]
    if (a && b) {
      spawned ??= (b.start - a.start) * 10
    }
    if (m['daemon-current-ready'] || m['daemon-init-done']) {
      break
    }
  }
  limit(0)
  const gate = m['first-window-startup-services-start'],
    init = m['daemon-init-start']
  const r = {
    files,
    reads,
    gate,
    gap: init - gate,
    spawned: spawned === null ? null : spawned - gate,
    ready: m['daemon-current-ready'] - gate
  }
  console.log(JSON.stringify(r))
  fs.appendFileSync(`${d.OUT}/gap.jsonl`, `${JSON.stringify(r)}\n`)
  await end()
  await started
  await end()
}
process.exit(0)
