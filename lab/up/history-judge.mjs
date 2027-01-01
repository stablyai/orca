// Judges "History kept when a terminal prints during the attach" in RULE.md: node history-judge.mjs <job folder>…
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const sessions = process.argv
  .slice(2)
  .flatMap((dir) => readdirSync(dir).map((file) => join(dir, file)))
  .filter((file) => /\/7\d{4}-(main|fix)-20-nolook-fit\.json$/.test(file))
  .map((file) => JSON.parse(readFileSync(file, 'utf8')))

for (const os of ['linux', 'win32']) {
  const of = (side) => sessions.filter((s) => s.os.startsWith(os) && s.side === side)
  const short = (s) => s.lines.filter((line) => !(line.unbroken >= 4900))
  const wrong = (s) =>
    s.lines.length !== 20 ||
    s.deadShells !== 0 ||
    s.lines.some((l) => l.repeated !== 0 || l.backward !== 0 || l.foreign !== 0)
  const list = (all) =>
    all
      .filter((s) => short(s).length)
      .map((s) => `${s.round}: ${short(s).map((l) => `${l.name}=${l.unbroken}`)}`)
      .join('; ') || 'none'
  const fix = of('fix').filter((s) => s.done === true)
  const main = of('main').filter((s) => s.done === true)
  const bad = fix.filter((s) => short(s).length || wrong(s))
  const shown = main.filter((s) => short(s).length).length
  const verdict = bad.length
    ? 'FAIL'
    : fix.length !== 12 || main.length !== 12 || shown < 3
      ? 'UNDECIDED'
      : 'PASS'
  console.log(`${os}: ${verdict}; finished fix ${fix.length}, main ${main.length}`)
  console.log(`  short on main: ${list(main)}`)
  console.log(`  short with the fix: ${list(fix)}; wrong: ${bad.filter(wrong).map((s) => s.round)}`)
}
