// loop.cjs <dir> <name> <times> <file> <args…>: waits for <dir>/go, runs a command that often in this terminal, then keeps the terminal open.
const fs = require('node:fs'),
  { join } = require('node:path'),
  { spawnSync } = require('node:child_process')
const [dir, name, times, file, ...args] = process.argv.slice(2)
fs.writeFileSync(join(dir, `${name}.ready`), String(process.pid))
const wait = setInterval(() => {
  if (!fs.existsSync(join(dir, 'go'))) {
    return
  }
  clearInterval(wait)
  let r
  for (let i = 0; i < +times; i++) {
    r = spawnSync(file, args, { stdio: 'inherit', shell: file.endsWith('.cmd') })
  }
  fs.writeFileSync(join(dir, `${name}.done`), `${r.status} ${r.error ?? ''}`)
  setInterval(() => {}, 1e6)
}, 200)
