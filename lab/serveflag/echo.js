// LAB ONLY. node echo.js <mark>: sends back each key; Ctrl-D ends it.
const [mark] = process.argv.slice(2)
process.stdin.setRawMode(true)
process.stdin.on('data', (d) => {
  if (d.includes(4)) {
    process.stdout.write(`\r\nQ${mark}Z\r\n`, () => process.exit(0))
  } else {
    process.stdout.write(d)
  }
})
process.stdout.write(`\r\nR${mark}Y\r\n`)
