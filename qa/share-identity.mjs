// #83132: what Node reports over \\wsl.localhost for one folder: after mkdir, after Git in the distro wrote into it (or failed), after a rename; then the same delete Orca does
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { lstat, mkdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
const { log, sleep } = q
const u = (s) => { const r = spawnSync('wsl.exe', ['-d', 'qarun', '-u', 'u', '--', 'bash', '-s'], { input: s + '\n', encoding: 'utf8', timeout: 60000, windowsHide: true }); return `${r.stdout ?? ''}${r.stderr ?? ''}`.replaceAll('\0', '').trim() }
export async function run() {
  app(); q.hold('qarun'); const id = Date.now().toString(36).slice(-4), L = `/home/u/id${id}`, W = `\\\\wsl.localhost\\qarun\\home\\u\\id${id}`; log(`node ${process.version}; ` + u(`mkdir -p ${L}/src && cd ${L}/src && git init -q -b main && echo one > a.txt && git add -A && git -c user.name=qa -c user.email=qa@example.invalid commit -qm one; git --version`))
  const same = (a, b) => a.dev === b.dev && a.ino === b.ino && a.birthtimeMs === b.birthtimeMs
  for (const how of ['works', 'fails', 'fails', 'rename only']) {
    const n = `f-${how.replace(' ', '-')}-${Math.random().toString(36).slice(2, 6)}`, p = join(W, n), first = {}; let at = p, name = n
    const read = async (t) => { for (let i = 1; i <= 4; i++) { try { const s = await lstat(at), b = await lstat(at, { bigint: true }); first.s ??= s; log(`READ ${how} | ${t} ${i} | dev ${s.dev} ino ${s.ino} birthtimeMs ${s.birthtimeMs} | bigint dev ${b.dev} ino ${b.ino} birthtimeNs ${b.birthtimeNs} mtimeNs ${b.mtimeNs} ctimeNs ${b.ctimeNs} | same as at the start ${same(first.s, s)}`) } catch (e) { log(`READ ${how} | ${t} ${i} | ${e.code}`) } await sleep(i === 3 ? 3000 : 300) } log(`LINUX ${how} | ${t} | ` + u(`stat -c 'dev %d ino %i birth %w change %z modify %y' ${L}/${name}`)) }
    await mkdir(p); await read('after mkdir')
    if (how !== 'rename only') { log(`git: ${u(`git clone file://${L}/${how === 'works' ? 'src' : 'nothere'} ${L}/${n} 2>&1`)}`); await read('after Git') }
    if (how !== 'fails') { name = n + '-moved'; at = join(W, name); await rename(p, at); await read('after rename') }
    let err = 'no error'; await rm(at, { recursive: true, force: true, maxRetries: 0 }).catch((e) => { err = `${e.code} ${e.syscall} ${e.message}` }); await sleep(500); log(`RESULT ${how}: delete as in Orca: ${err}, still there ${existsSync(at)}, Linux: ${u(`ls -ld ${L}/${name} 2>&1`)}`)
  }
  process.exit(0)
}
