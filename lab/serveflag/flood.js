// LAB ONLY. node flood.js <file> <mark>: prints without pause until the file exists.
const { existsSync } = require('node:fs')
const [file, mark] = process.argv.slice(2)
const block = Array.from({ length: 200 }, (_, i) => `${i} flooding line ${i * 31} 0123456789`).join(
  '\r\n'
)
const next = () => {
  if (existsSync(file)) {
    process.stdout.write(`\r\nQ${mark}Z\r\n`)
  } else if (process.stdout.write(`${block}\r\n`)) {
    setImmediate(next)
  } else {
    process.stdout.once('drain', next)
  }
}
next()
