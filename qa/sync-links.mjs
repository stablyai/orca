// #84644: syncSkillLinks of bot-skill-links.ts @ab0e1714, the unchanged file, on dead junctions into a distro. Judged by readdir, lstat does not see them
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { syncSkillLinks } from './bot-skill-links.ts'
const OUT = process.env.QA_OUT; mkdirSync(OUT, { recursive: true }); const log = (m) => { const l = `${new Date().toISOString().slice(11, 23)} ${m}`; console.log(l); appendFileSync(`${OUT}/sync-links.txt`, l + '\n') }
const run = (f, ...a) => { try { return execFileSync(f, a, { env: { ...process.env, WSL_UTF8: '1' }, encoding: 'utf8', timeout: 60000 }).trim() } catch (e) { return `${e.stdout ?? ''}${e.stderr ?? ''}`.trim() } }
const wsl = (...a) => run('wsl.exe', ...a), state = () => /qarun\s+(\w+)/.exec(wsl('-l', '-v'))?.[1], wait = (ms) => new Promise((r) => setTimeout(r, ms))
const D = 'C:\\qa-sync', T = '\\\\wsl.localhost\\qarun\\home\\u\\sync-skill', C = `${D}\\project\\c-skill`
const inDistro = () => wsl('-d', 'qarun', '-u', 'u', '--', 'find', '/home/u/sync-skill', '-type', 'f', '-size', '-9', '-printf', '%p_%s_%T@,')
const names = (dir) => readdirSync(dir), dirCmd = (dir) => run('cmd.exe', '/d', '/c', `dir /al ${dir}`).split(/\r?\n/).filter((l) => /JUNCTION|SYMLINK/.test(l)).join(' ; ') || 'no links'
const verdict = (name, ok, why) => log(`VERDICT ${ok ? 'PASS' : 'FAIL'} ${name} | ${JSON.stringify(why)}`)
const sync = async (title, dir, links) => { const f = await syncSkillLinks(dir, new Map(links)).catch((e) => ['THROWS ' + e]); log(`${title}: failures ${JSON.stringify(f.map(String))}, readdir ${JSON.stringify(names(dir))}, dir ${dirCmd(dir)}`); return f }
wsl('-d', 'qarun', '-u', 'u', '--', 'mkdir', '-p', '/home/u/sync-skill/more'); for (const f of ['SKILL.md', 'more/a.txt']) wsl('-d', 'qarun', '-u', 'u', '--', 'cp', '/etc/hostname', '/home/u/sync-skill/' + f)
mkdirSync(join(C, 'more'), { recursive: true }); writeFileSync(join(C, 'SKILL.md'), 'c'); writeFileSync(join(C, 'more', 'a.txt'), 'a'); const before = inDistro(); log(`node ${process.version}, in the distro ${before}`); if (!/SKILL\.md/.test(before)) throw new Error('SETUP: no files in the distro')
/** the call the old code made */
const dead = async (n) => { const dir = join(D, n); mkdirSync(dir, { recursive: true }); await symlink(T, join(dir, 'wsl-skill'), 'junction'); log(`${n}: dead junction made, readdir ${JSON.stringify(names(dir))}, dir ${dirCmd(dir)}`); if (!names(dir).includes('wsl-skill')) throw new Error('SETUP: no junction'); return dir }
{ const d = await dead('one'), f = await sync('1 synced without the skill', d, []); verdict('1 the dead junction is gone', !names(d).length && !f.length, names(d)); const now = inDistro(); verdict('1 the files in the distro are untouched', now === before, now) }
{ const d = await dead('two'); for (const n of ['first', 'second']) { const f = await sync(`2 ${n} sync, WSL skill before the C: skill`, d, [['wsl-skill', T], ['c-skill', C]]); verdict(`2 ${n} sync: one failure, C: link made, no entry for the WSL skill`, f.length === 1 && !/THROWS/.test(String(f[0])) && names(d).join() === 'c-skill' && readFileSync(join(d, 'c-skill', 'SKILL.md'), 'utf8') === 'c', names(d)) } verdict('2 the files in the distro are untouched', inDistro() === before, inDistro())
  const f = await sync('3 the C: skill unlinked', d, []); verdict('3 the link is gone, the C: folder keeps its files', !f.length && !names(d).length && readFileSync(join(C, 'SKILL.md'), 'utf8') === 'c' && readFileSync(join(C, 'more', 'a.txt'), 'utf8') === 'a', [names(d), names(C)]) }
async function stopped(title, dir, links) { for (let i = 0; i < 6 && state() !== 'Stopped'; i++) { wsl('--terminate', 'qarun'); await wait(8000) } if (state() !== 'Stopped') throw new Error('SETUP: the distro does not stay stopped'); const t = Date.now(), f = await sync(title, dir, links), seen = [state()]; for (let i = 0; i < 10; i++) { await wait(3000); seen.push(state()) } log(`${title}: took ${Date.now() - t - 30000} ms with the first look, states ${seen}`); return { f, stayed: seen.every((s) => s === 'Stopped') } }
{ const d = await dead('four'), r = await stopped('4 distro stopped, synced without the skill', d, []); verdict('4 the entry is gone and the distro stays stopped', !names(d).length && !r.f.length && r.stayed, [names(d), r.stayed]) }
{ const d = await dead('five'), r = await stopped('4b distro stopped, the WSL skill still wanted', d, [['wsl-skill', T], ['c-skill', C]]); verdict('4b one failure, C: link made, the distro stays stopped', r.f.length === 1 && names(d).join() === 'c-skill' && r.stayed, [names(d), r.stayed]) }
verdict('4 the files in the distro are untouched', inDistro() === before, inDistro())
