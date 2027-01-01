// spill.cjs <dir> <name> [title|-] [lines]: one line, then on <dir>/go 90,000 lines at once (3.2 MB), then 20 lines a second until <dir>/stop.
const fs = require('node:fs'),
  { join } = require('node:path')
const [dir, name, title, burstLines, quiet] = process.argv.slice(2),
  BURST = +(burstLines ?? 90000)
// Each terminal has its own letters, so a line in the wrong one is noticed.
const letters = 'abcdefghijklmnopqrstuvwxyz',
  turn = +/\d+$/.exec(name)[0] % 26,
  word = letters.slice(turn) + letters.slice(0, turn)
let n = 0
const wrote = []
const line = () => `P${++n}# ${word}\r\n`
const at = () => {
  const f = join(dir, `${name}.at`)
  try {
    fs.writeFileSync(`${f}.new`, String(n))
    fs.renameSync(`${f}.new`, f)
  } catch {}
}
fs.writeFileSync(join(dir, `${name}.spillpid`), String(process.pid))
// Typing is accepted once a key arrives here. Raw, so it isn't echoed among the numbered lines.
process.stdin.setRawMode?.(true)
process.stdin.on('data', (d) => {
  fs.appendFileSync(join(dir, `${name}.keys`), d)
  fs.appendFileSync(join(dir, `${name}.keyat`), `${Date.now()} ${d}\n`)
  if (d.includes('q') && !fs.existsSync(join(dir, `${name}.key`))) {
    fs.writeFileSync(join(dir, `${name}.key`), String(Date.now()))
  }
})
if (title && title !== '-') {
  process.stdout.write(`\x1b]0;${title}\x07`)
}
process.stdout.write(line())
at()
const steady = () => {
  at()
  const t = setInterval(() => {
    if (fs.existsSync(join(dir, 'stop'))) {
      clearInterval(t)
      process.stdout.write(`P-END-${n}#\r\n`, () => {
        fs.writeFileSync(join(dir, `${name}.last`), JSON.stringify({ n, wrote }))
        process.exit(0)
      })
      return
    }
    process.stdout.write(line())
    wrote.push([n, Date.now()])
    // A file renamed 20 times a second by each terminal is work for the machine that no user has.
    if (!quiet) {
      at()
    }
  }, 50)
}
const burst = () => {
  let s = ''
  for (let i = 0; i < 400 && n < BURST; i++) {
    s += line()
  }
  process.stdout.write(s, () => (n < BURST ? setImmediate(burst) : steady()))
}
const wait = setInterval(() => {
  if (fs.existsSync(join(dir, 'go'))) {
    clearInterval(wait)
    burst()
  }
}, 200)
