// LAB ONLY. node stamp.js <bytes per second, 0 for full speed> <mark>: every line carries the time it was printed. Ctrl+C prints the mark and ends it.
const [rate, mark] = process.argv.slice(2)
const from = Date.now()
let sent = 0
let n = 0
process.on('SIGINT', () => process.stdout.write(`\r\nQ${mark}Z\r\n`, () => process.exit(0)))
const block = () => {
  const at = Date.now()
  let s = ''
  for (let i = 0; i < 40; i++) {
    s += `T${at} ${String(++n).padStart(8)} the quick brown fox jumps over it\r\n`
  }
  return s
}
const next = () => {
  if (+rate && sent >= ((Date.now() - from) / 1000) * +rate) {
    setTimeout(next, 4)
    return
  }
  const s = block()
  sent += s.length
  if (process.stdout.write(s)) {
    setImmediate(next)
  } else {
    process.stdout.once('drain', next)
  }
}
next()
