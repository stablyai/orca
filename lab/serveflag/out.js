// LAB ONLY. node out.js <MB> <mark>: prints that much text, some coloured, then the mark.
const [mb, mark] = process.argv.slice(2)
const lines = Array.from({ length: 400 }, (_, i) =>
  i % 4 === 0
    ? `\x1b[38;5;${i % 256}m${String(i).padStart(6)}\x1b[0m \x1b[1mconst\x1b[22m value${i} = await load('part-${i}')`
    : `${String(i).padStart(6)} the quick brown fox jumps over the lazy dog ${i * 7919}`
)
const block = `${lines.join('\r\n')}\r\n`
let left = Math.ceil((+mb * 1e6) / block.length)
const next = () => {
  while (left-- > 0) {
    if (!process.stdout.write(block)) {
      process.stdout.once('drain', next)
      return
    }
  }
  process.stdout.write(`\r\nQ${mark}Z\r\n`)
}
next()
