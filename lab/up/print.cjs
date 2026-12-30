// print.cjs <kind>: output of common shapes.
const E = '\x1b',
  kind = process.argv[2]
const line = {
  plain: (i) => `line ${i} of a build log with some words in it\r\n`,
  color: (i) =>
    `${E}[32m✓${E}[39m test ${i} ${E}[2m(${i % 90} ms)${E}[22m ${E}[38;5;${i % 256}mtag${E}[0m\r\n`,
  link: (i) => `${E}]8;;https://example.com/${i}${E}\\file ${i}${E}]8;;${E}\\ changed\r\n`,
  progress: (i) => `\r${E}[2K${E}[32m[${i}]${E}[39m working${i % 4 ? '' : '\r\n'}`,
  wide: (i) => `${i} 漢字かな交じり文 é ü 🎉 ${'long '.repeat(i % 50)}\r\n`
}[kind]
let i = 0
const more = () => {
  let s = ''
  while (s.length < 16000) {
    s += line(++i)
  }
  process.stdout.write(s, () => (i < 90000 ? setImmediate(more) : undefined))
}
more()
