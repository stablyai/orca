// make-child.cjs <pid of the real daemon> <new folder> <out.json>: the real daemon's own command line, with its folder replaced. Prints option names only
const fs = require('node:fs'), { dirname } = require('node:path')
const [pid, dir, out] = process.argv.slice(2), argv = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').slice(0, -1), file = fs.readlinkSync(`/proc/${pid}/exe`)
const args = argv.slice(1), at = (n) => args.indexOf(n) + 1
if (!at('--token') || !at('--socket')) throw new Error('unexpected options: ' + args.filter((a) => a.startsWith('--')).map((a) => a.split('=')[0]).join(' '))
const old = [dirname(args[at('--token')]), dirname(args[at('--socket')])]
for (const n of ['--token', '--socket', '--pid-record', '--log-file']) if (at(n)) args[at(n)] = dir + '/' + args[at(n)].split('/').pop()
if (at('--launch-nonce')) args[at('--launch-nonce')] = require('node:crypto').randomUUID()
fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.writeFileSync(out, JSON.stringify({ file, args, ipc: true, cwd: dir, env: { ELECTRON_RUN_AS_NODE: '1', ORCA_USER_DATA_PATH: dir } }), { mode: 0o600 })
console.log('options', args.filter((a) => a.startsWith('--')).map((a) => a.split('=')[0]).join(' '), '| old folder left in', args.filter((a) => old.some((o) => a.includes(o + '/'))).length, 'of them')
