// gen.cjs paced|flood|burst <dir> [lines]: numbered lines; the count that was written goes to a file.
const fs = require('node:fs'),
  { join } = require('node:path')
const [kind, dir, lines, mark = ''] = process.argv.slice(2),
  tag = kind[0].toUpperCase()
const pad = 'abcdefghijklmnopqrstuvwxyz'
let n = 0
const stop = () => fs.existsSync(join(dir, `${kind}.stop`))
const line = () => `${tag}${++n}# ${pad}\r\n`
const end = (t0) =>
  process.stdout.write(`${tag}-END-${n}#${mark}\r\n`, () => {
    fs.writeFileSync(join(dir, `${kind}.last`), JSON.stringify({ n, ms: Date.now() - t0 }))
    process.exit(0)
  })
const t0 = Date.now()
// Replaced in one go, so a reader never sees an empty count.
const at = (v) => {
  const f = join(dir, `${kind}.at`)
  try {
    fs.writeFileSync(`${f}.new`, String(v))
    fs.renameSync(`${f}.new`, f)
  } catch {}
}
if (kind === 'fixed') {
  for (let i = 1; i <= 300; i++) {
    console.log(`\x1b[3${i % 8}mfixed ${i} 日本 café\x1b[0m`)
  }
  return
}
fs.writeFileSync(join(dir, `${kind}.pid`), String(process.pid))
if (kind === 'slow' || kind === 'paced' || kind === 'heavy' || kind === 'seam') {
  // seam: the third argument is the number to start after.
  if (kind === 'seam') {
    n = Number(lines)
  }
  // slow: one line a second; paced: 20 lines a second; heavy: 1000, so 5,000 kept rows cover the last five seconds.
  const [per, every] = {
    slow: [1, 1000],
    paced: [2, 100],
    heavy: [50, 50],
    seam: mark === '50' ? [50, 50] : [10, 10]
  }[kind]
  const t = setInterval(() => {
    if (stop()) {
      clearInterval(t)
      return end(t0)
    }
    let s = ''
    for (let i = 0; i < per; i++) {
      s += line()
    }
    process.stdout.write(s)
    at(n)
  }, every)
} else {
  const max = Number(lines ?? Infinity)
  const more = () => {
    if (n >= max || (kind === 'flood' && stop())) {
      return end(t0)
    }
    let s = ''
    for (let i = 0; i < 400 && n < max; i++) {
      s += line()
    }
    if (kind === 'flood') {
      at(n)
    }
    process.stdout.write(s, () => setImmediate(more))
  }
  more()
}
