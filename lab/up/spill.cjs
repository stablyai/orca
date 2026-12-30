// spill.cjs <dir> <name>: one line, then on <dir>/go 90,000 lines at once (3.2 MB), then 20 lines a second until <dir>/stop.
const fs = require('node:fs'),
  { join } = require('node:path')
const [dir, name] = process.argv.slice(2)
let n = 0
const line = () => `P${++n}# abcdefghijklmnopqrstuvwxyz\r\n`
const at = () => {
  const f = join(dir, `${name}.at`)
  try {
    fs.writeFileSync(`${f}.new`, String(n))
    fs.renameSync(`${f}.new`, f)
  } catch {}
}
fs.writeFileSync(join(dir, `${name}.spillpid`), String(process.pid))
process.stdout.write(line())
at()
const steady = () => {
  at()
  const t = setInterval(() => {
    if (fs.existsSync(join(dir, 'stop'))) {
      clearInterval(t)
      process.stdout.write(`P-END-${n}#\r\n`, () => {
        fs.writeFileSync(join(dir, `${name}.last`), JSON.stringify({ n }))
        process.exit(0)
      })
      return
    }
    process.stdout.write(line())
    at()
  }, 50)
}
const burst = () => {
  let s = ''
  for (let i = 0; i < 400 && n < 90000; i++) {
    s += line()
  }
  process.stdout.write(s, () => (n < 90000 ? setImmediate(burst) : steady()))
}
const wait = setInterval(() => {
  if (fs.existsSync(join(dir, 'go'))) {
    clearInterval(wait)
    burst()
  }
}, 200)
