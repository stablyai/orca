// node sample-family.cjs <server pid>: one line per process per look, every 5 s for 125 s, once the server is 180 s old.
// Linux only. Reads /proc/<pid>/stat, io and comm, never cmdline or environ.
const fs = require('node:fs')
const read = (path) => fs.readFileSync(path, 'utf8')
const root = process.argv[2]
const stat = (pid) => read(`/proc/${pid}/stat`).replace(/^.*[)] /su, '').split(' ')
const age = () => Math.floor(Number(read('/proc/uptime').split(' ')[0]) - Number(stat(root)[19]) / 100)
const field = (io, name) => Number(io.split(`\n${name}: `)[1].split('\n')[0])
function family() {
  const all = fs.readdirSync('/proc').filter((name) => Number(name) > 0).flatMap((pid) => {
    try { return [[pid, stat(pid)]] } catch { return [] }
  })
  const ids = new Set([root])
  for (let size = 0; size !== ids.size; ) {
    size = ids.size
    for (const [pid, now] of all) if (ids.has(now[1])) ids.add(pid)
  }
  return all.filter(([pid]) => ids.has(pid))
}
const first = new Map(); const last = new Map(); const moved = new Map()
let look = 0
function sample() {
  for (const [pid, now] of family()) {
    try {
      const io = read(`/proc/${pid}/io`); const wchar = field(io, 'wchar'); const disk = field(io, 'write_bytes')
      const cpu = Number(now[11]) + Number(now[12]) + Number(now[13]) + Number(now[14])
      const name = read(`/proc/${pid}/comm`).trim(); const key = `${pid} ${now[19]}`
      if (!first.has(key)) first.set(key, { name, sid: now[3], ppid: now[1], wchar, disk, cpu, look })
      else if (wchar > last.get(key).wchar) moved.set(key, (moved.get(key) ?? 0) + 1)
      last.set(key, { wchar, disk, cpu })
      console.log(`look=${look} age=${age()} pid=${pid} ppid=${now[1]} sid=${now[3]} name=${name} state=${now[0]} wchar=${wchar} write_bytes=${disk} syscw=${field(io, 'syscw')} cpu=${cpu}`)
    } catch (error) { console.log(`look=${look} pid=${pid} unreadable ${error.code ?? error.name}`) }
  }
  if (++look <= 25) return setTimeout(sample, 5000)
  for (const [key, a] of first) {
    const b = last.get(key)
    console.log(`SUM pid=${key.split(' ')[0]} name=${a.name} ppid=${a.ppid} sid=${a.sid} ${a.sid === stat(root)[3] ? 'same-session' : 'own-session'} from_look=${a.look} wchar=+${b.wchar - a.wchar} looks_moved=${moved.get(key) ?? 0} write_bytes=+${b.disk - a.disk} cpu=+${b.cpu - a.cpu}`)
  }
}
const wait = () => (age() < 180 ? setTimeout(wait, 1000) : sample())
wait()
