// paced.cjs MBPS FILE: coloured lines at a steady rate; FILE holds what was really handed to the terminal.
const fs = require('node:fs'), [, , rate, file] = process.argv
const chunk = Array(350).fill('\x1b[32m' + 'abcdefghij'.repeat(8) + '\x1b[0m').join('\r\n') + '\r\n'
let sent = 0, done = 0
const t0 = Date.now()
setInterval(() => {
  while (sent < ((Date.now() - t0) / 1000) * rate * 1e6 && process.stdout.writableLength < 1e6 && sent - done < 1e6) { sent += chunk.length; process.stdout.write(chunk, () => (done += chunk.length)) }
}, 10)
setInterval(() => fs.writeFileSync(file, String(done)), 200)
setTimeout(() => process.exit(), 600000)
