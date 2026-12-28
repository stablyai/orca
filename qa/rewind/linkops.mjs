// What single file calls from Windows answer for a Linux symlink in a distro, over \\wsl.localhost. Every changing call gets a fresh link; the distro itself says what is there afterwards.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs/promises'
import { appendFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
const out = process.env.QA_OUT, WHO = process.versions.bun ? 'bun ' + process.versions.bun : 'node ' + process.version + ' uv ' + process.versions.uv; mkdirSync(out, { recursive: true })
const log = (s) => { const l = `[${WHO}] ${s}`; console.log(l); appendFileSync(join(out, 'log.txt'), l + '\n') }
const env = Object.fromEntries(['SystemRoot', 'PATH', 'Path', 'SystemDrive', 'USERPROFILE'].filter((n) => process.env[n]).map((n) => [n, process.env[n]]))
const sh = (s) => { const r = spawnSync('wsl.exe', ['-d', 'qarun', '-u', 'u', '--exec', 'bash', '-s'], { input: 'set -e\n' + s, encoding: 'utf8', env, windowsHide: true }); if (r.status !== 0) throw new Error('SETUP ' + r.stderr.slice(-300) + s.slice(0, 150)); return r.stdout.trim() }
const PLACES = { home: ['/home/u/lops', '\\\\wsl.localhost\\qarun\\home\\u\\lops'], 'home by wsl$': ['/home/u/lops', '\\\\wsl$\\qarun\\home\\u\\lops'], 'mnt-c by share': ['/mnt/c/lops', '\\\\wsl.localhost\\qarun\\mnt\\c\\lops'], 'mnt-c as C:': ['/mnt/c/lops', 'C:\\lops'] }
const say = async (f) => { try { const r = await f(); return r === undefined ? 'ok' : typeof r === 'string' ? JSON.stringify(r) : JSON.stringify(r) } catch (e) { return `${e.code}(${e.errno}) ${e.syscall ?? ''}` } }
const kindOf = (s) => (s.isSymbolicLink() ? 'link' : s.isDirectory() ? 'folder' : s.isFile() ? 'file' : 'other')
for (const [place, [L, W]] of Object.entries(PLACES).filter(([p]) => !process.env.LOPS || p.includes(process.env.LOPS))) {
  const KINDS = { 'to a folder, relative': 'real', 'to a folder, absolute': L + '-out', 'to a file, relative': 'real/x.txt', 'to a file, absolute': L + '-out/x.txt', 'to nothing': 'nowhere', 'to itself': 'k' }
  for (const [kind, target] of Object.entries(KINDS)) try {
    const fresh = () => sh(`rm -rf ${L} ${L}-out; mkdir -p ${L}/real ${L}/bak ${L}-out; echo in > ${L}/real/x.txt; echo out > ${L}-out/x.txt; echo f > ${L}/file; ln -s '${target}' ${L}/k`)
    const state = () => sh(`cd ${L}; for i in k k2 bak/k; do [ -L $i ] && echo "$i -> $(readlink $i)" || { [ -e $i ] && echo "$i $(stat -c %F $i)" || true; }; done; [ "$(cat real/x.txt)" = in ] && [ "$(cat ${L}-out/x.txt)" = out ] || echo TARGET CHANGED`).replaceAll('\n', '; ') || 'nothing left'
    const k = join(W, 'k'), k2 = join(W, 'k2'), b = join(W, 'bak', 'k'); fresh()
    const LOOK = { lstat: async () => kindOf(await fs.lstat(k)), 'lstat bigint': async () => { const s = await fs.lstat(k, { bigint: true }); return `${kindOf(s)} ino ${s.ino !== 0n} mode ${s.mode.toString(8)}` }, stat: async () => kindOf(await fs.stat(k)), readlink: () => fs.readlink(k), realpath: () => fs.realpath(k), access: () => fs.access(k), existsSync: async () => String(existsSync(k)), 'entry in readdir': async () => { const e = (await fs.readdir(W, { withFileTypes: true })).find((e) => e.name === 'k'); return e ? kindOf(e) : 'NOT LISTED' }, 'open to read': async () => { const h = await fs.open(k, 'r'); await h.close(); return 'opened' }, readdir: async () => (await fs.readdir(k)).join(), 'lstat k/x.txt': async () => kindOf(await fs.lstat(join(k, 'x.txt'))), 'lstat k/none': async () => kindOf(await fs.lstat(join(k, 'none'))) }
    const looks = {}; for (const [n, f] of Object.entries(LOOK)) looks[n] = await say(f); log(`LOOK ${place} | ${kind} | ${Object.entries(looks).map(([n, r]) => n + ': ' + r).join(' | ')}`)
    const CHANGE = { 'rename in the folder': () => fs.rename(k, k2), 'rename to another folder': () => fs.rename(k, b), 'rename there and back': async () => { await fs.rename(k, b); await fs.rename(b, k) }, 'rename a file over it': () => fs.rename(join(W, 'file'), k), unlink: () => fs.unlink(k), 'rm force': () => fs.rm(k, { force: true }), 'rm recursive force': () => fs.rm(k, { recursive: true, force: true }), rmdir: () => fs.rmdir(k), 'write through it': () => fs.writeFile(k, 'w'), 'rm parent recursive (as bak/k)': async () => { await fs.rename(k, b); await fs.rm(join(W, 'bak'), { recursive: true, force: true }) }, 'unlink, then symlink from Windows': async () => { await fs.unlink(k); await fs.symlink(target, k) } }
    for (const [n, f] of Object.entries(CHANGE)) { fresh(); const r = await say(f); log(`CHANGE ${place} | ${kind} | ${n}: ${r} | now: ${state()}`) }
  } catch (e) { log(`NO RESULT ${place} | ${kind} | ${e.stack}`) }
}
