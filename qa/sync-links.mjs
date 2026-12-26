// #84350: syncLinks of bot-skill-projects.ts @1e8ca5c9, copied unchanged except for the log lines; one skill in a distro, one on C:
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, writeFileSync, lstatSync, rmSync } from 'node:fs'
import { mkdir, readdir, realpath, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
const OUT = process.env.QA_OUT; mkdirSync(OUT, { recursive: true }); const log = (m) => { const l = `${new Date().toISOString().slice(11, 23)} ${m}`; console.log(l); appendFileSync(`${OUT}/sync-links.txt`, l + '\n') }
const wsl = (...a) => execFileSync('wsl.exe', a, { env: { ...process.env, WSL_UTF8: '1' }, encoding: 'utf8', timeout: 60000 }).trim(), state = () => /qarun\s+(\w+)/.exec(wsl('-l', '-v'))?.[1]
const there = (p) => { try { return lstatSync(p).isSymbolicLink() ? 'link still there' : 'there, not a link' } catch (e) { return 'gone (' + e.code + ')' } }
async function syncLinks(skillsDir, links) {
  await mkdir(skillsDir, { recursive: true })
  const present = new Set()
  for (const entry of await readdir(skillsDir, { withFileTypes: true })) {
    if (!entry.isSymbolicLink()) { log(`   ${entry.name}: not seen as a link`); continue }
    const path = join(skillsDir, entry.name), target = links.get(entry.name)
    if (target !== undefined && (await realpath(path).catch((e) => { log(`   ${entry.name}: realpath ${e.code}`); return null })) === target) present.add(entry.name)
    else { await rm(path, { force: true }).then(() => log(`   ${entry.name}: rm(force) without an error`), (e) => { log(`   ${entry.name}: rm(force) ${e.code}`); throw e }); log(`   ${entry.name}: after rm ${there(path)}`) }
  }
  for (const [link, target] of links) {
    if (present.has(link)) { log(`   ${link}: kept`); continue }
    const path = join(skillsDir, link)
    await symlink(target, path, 'junction').catch(async (error) => { if (error.code !== 'EEXIST' || (await realpath(path).catch(() => null)) !== target) { log(`   ${link}: symlink ${error.code} ${error.message}`); throw error } }); log(`   ${link}: made`)
  }
}
const D = 'C:\\qa-sync', WSL = '\\\\wsl.localhost\\qarun\\home\\u\\sync-skill', C = `${D}\\project\\c-skill`, C2 = `${D}\\project\\c-new`
wsl('-d', 'qarun', '-u', 'u', '--', 'bash', '-lc', 'mkdir -p ~/sync-skill && echo x > ~/sync-skill/SKILL.md'); for (const c of [C, C2]) { mkdirSync(c, { recursive: true }); writeFileSync(join(c, 'SKILL.md'), 'x') }
const sync = async (title, dir, links) => { log(`${title} (distro ${state()})`); await syncLinks(dir, new Map(links)).then(() => log(`RESULT ${title}: no error`), (e) => log(`RESULT ${title}: THROWS ${e.code}`)); for (const n of ['wsl-skill', 'c-skill', 'c-new']) log(`   at the end ${n}: ${there(join(dir, n))}`) }
const W = ['wsl-skill', WSL], A = ['c-skill', C], N = ['c-new', C2]; log('node ' + process.version)
for (const [name, order] of [['distro first', (n) => [W, A, ...n]], ['C: first', (n) => [A, ...n, W]]]) { const dir = join(D, name.replace(/\W/g, '')); await sync(`${name}: first sync`, dir, order([])); await sync(`${name}: second sync, the same links`, dir, order([])); await sync(`${name}: third sync, another project on C: linked`, dir, order([N])); await sync(`${name}: the WSL project unlinked`, dir, [A, N]); await sync(`${name}: everything unlinked`, dir, []) }
const p = join(D, 'distrofirst', 'wsl-skill'); log('other ways to remove it, before: ' + there(p)); for (const [n, f] of [['rm recursive+force', () => rm(p, { recursive: true, force: true })], ['unlink', async () => (await import('node:fs/promises')).unlink(p)], ['rmdir', async () => (await import('node:fs/promises')).rmdir(p)]]) { if (there(p).startsWith('gone')) await symlink(WSL, p, 'junction'); await f().then(() => log(`RESULT ${n}: no error, ${there(p)}`), (e) => log(`RESULT ${n}: ${e.code}, ${there(p)}`)) }
rmSync(D, { recursive: true, force: true })
