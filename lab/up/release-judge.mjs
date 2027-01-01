// Judges "Release check" in RULE.md: node release-judge.mjs <job folder>…
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// --hourly: the published hourly in main's place; --downgrade: 3 sessions from it back to v1.4.329, reported only.
const has = (x) => process.argv.includes(x),
  want = has('--downgrade') ? 3 : 12,
  NAME = has('--downgrade')
    ? /\/\d{5}-hourly\+v329-20-nolook-fit\.json$/
    : has('--hourly')
      ? /\/\d{5}-v329\+hourly-20-nolook-fit\.json$/
      : /\/7[56]\d{3}-v329\+main-20-nolook-fit\.json$/
const sessions = process.argv
  .slice(2)
  .filter((a) => !a.startsWith('--'))
  .flatMap((dir) => readdirSync(dir).map((file) => join(dir, file)))
  .filter((file) => NAME.test(file))
  .map((file) => JSON.parse(readFileSync(file, 'utf8')))
for (const os of ['linux', 'win32']) {
  const all = sessions.filter((s) => s.os.startsWith(os)),
    done = all.filter((s) => s.done === true)
  const faults = done.flatMap((s) => [
    ...(s.deadShells === 0 ? [] : [`${s.round}: dead shells ${s.deadShells}`]),
    ...(s.lines.length === 20 ? [] : [`${s.round}: ${s.lines.length} terminals`]),
    ...s.lines
      .filter(
        (l) =>
          !(l.unbroken >= 4900) ||
          l.missing ||
          l.repeated ||
          l.backward ||
          l.foreign ||
          l.last !== l.written
      )
      .map((l) => `${s.round} ${l.name}: ${JSON.stringify(l).slice(0, 160)}`)
  ])
  console.log(
    `${os}: ${faults.length ? 'FAIL' : done.length === want ? 'PASS' : 'UNDECIDED'}; finished ${done.length} of ${all.length}; fewest lines ${Math.min(...done.flatMap((s) => s.lines.map((l) => l.unbroken)))}`
  )
  console.log(
    '   services',
    JSON.stringify(
      Object.entries(
        Object.groupBy(
          done,
          (s) =>
            `${s.old.app} ${s.old.kind} to ${s.service.app} ${s.service.kind}, moved ${s.moved}`
        )
      ).map(([k, v]) => `${v.length} x ${k}`)
    )
  )
  for (const f of faults) {
    console.log('  ', f)
  }
  for (const s of all.filter((s) => s.done !== true)) {
    console.log('   stopped', s.id, s.stopped)
  }
}
