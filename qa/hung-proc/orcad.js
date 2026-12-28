// Stand-in for a server that never gets ready. Lies in each slot as orcad.js, so its command line is that of the slot's server; QA_ROLE says how it behaves
const fs = require('node:fs'), { spawn } = require('node:child_process'), role = process.env.QA_ROLE, GO = '/home/u/qa-hung/go'
const burn = (ms) => { const t = process.cpuUsage(); for (;;) { const u = process.cpuUsage(t); if (u.user + u.system >= ms * 1000) return } }
const light = () => setInterval(() => burn(50), 1000), rest = () => setInterval(() => {}, 1 << 30)
const start = (r, o) => spawn(process.execPath, [__filename], { env: { PATH: process.env.PATH, QA_ROLE: r }, stdio: 'ignore', ...o })
/** seconds after the check began */
const after = (s, f) => { const i = setInterval(() => { if (fs.existsSync(GO)) { clearInterval(i); setTimeout(f, s * 1000) } }, 500) }
const roles = {
  idle: rest, idle2: rest, idle3: rest, foreign: rest, paused: rest, ready: rest, young: rest, light, six: () => setInterval(() => burn(60), 1000),
  windir: () => setInterval(() => fs.appendFileSync('/mnt/c/qa-hung/small.txt', 'x\n'), 3000),
  single: () => { rest(); after(60, () => fs.writeFileSync('/mnt/c/qa-hung/single.bin', Buffer.alloc(65536, 1))) },
  minute: () => setInterval(() => fs.appendFileSync('/home/u/qa-hung/minute/line.log', 'still here\n'), 60000),
  parent: () => { start('light'); rest() },
  orphan: () => { start('middle'); rest(); after(16, light) },
  middle: () => { start('helper', { detached: true }); after(10, () => process.exit(0)) },
  helper: () => { burn(6000); after(15, () => process.exit(0)) }
}
roles[role]()
