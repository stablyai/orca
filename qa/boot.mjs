// Which Git command on Windows starts a stopped distro that only holds other worktrees of the repo? No Orca.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
const run = (c, a, cwd) => { const t = Date.now(), r = spawnSync(c, a, { cwd, encoding: 'utf8', windowsHide: true, timeout: 90000, env: { ...process.env, WSL_UTF8: '1' } }); return { code: r.status, out: ((r.stdout ?? '') + (r.stderr ?? '')).trim().slice(0, 200), ms: Date.now() - t } }
const git = (cwd, ...a) => run('git', ['-c', 'safe.directory=*', ...a], cwd)
const running = () => run('wsl.exe', ['-l', '--running', '-q']).out.includes('qarun')
const base = 'C:\\qaboot', repo = base + '\\repo'
rmSync(base, { recursive: true, force: true }); mkdirSync(repo, { recursive: true })
console.log(git(repo, '--version').out)
git(repo, 'init', '-q', '-b', 'main'); git(repo, 'config', 'user.email', 'q@example.invalid'); git(repo, 'config', 'user.name', 'q'); writeFileSync(repo + '\\a.txt', 'a\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'x')
console.log('mkdir', run('wsl.exe', ['-d', 'qarun', '-u', 'root', '--exec', 'sh', '-c', 'mkdir -p /srv/ws && chmod 777 /srv/ws && ls -ld /srv/ws']).out)
for (let i = 1; i <= 3; i++) { const r = git(repo, 'worktree', 'add', '-q', '-b', 'aa' + i, `//wsl.localhost/qarun/srv/ws/aa${i}`); console.log('add aa' + i, r.code, r.out) }
console.log('records', readdirSync(repo + '\\.git\\worktrees').join(' '))
if (readdirSync(repo + '\\.git\\worktrees').length !== 3) { console.log('SETUP FAILED'); process.exit(1) }
let n = 0
const target = () => { const w = `${base}\\t${++n}\\zz${n}`; mkdirSync(`${base}\\t${n}`); git(repo, 'worktree', 'add', '-q', '-b', 'zz' + n, w); return w }
const slash = (p) => p.replaceAll('\\', '/')
const cases = {
  'nothing, 8 s wait': () => () => ({ code: 0, out: '', ms: 0 }),
  'worktree list': () => () => git(repo, 'worktree', 'list', '--porcelain'),
  'remove, C:/ as recorded': (w) => () => git(repo, 'worktree', 'remove', '--', slash(w)),
  'remove, C:\\ backslashes': (w) => () => git(repo, 'worktree', 'remove', '--', w),
  'remove --force, C:\\ backslashes': (w) => () => git(repo, 'worktree', 'remove', '--force', '--', w),
  'remove, lower case drive': (w) => () => git(repo, 'worktree', 'remove', '--', 'c' + slash(w).slice(1)),
  'remove, folder in other case': (w) => () => git(repo, 'worktree', 'remove', '--', slash(w).replace('/qaboot/', '/QABOOT/')),
  'remove, through a junction': (w) => { const j = base + '\\j' + n; symlinkSync(w.slice(0, w.lastIndexOf('\\')), j, 'junction'); return () => git(repo, 'worktree', 'remove', '--', slash(j) + '/zz' + n) },
  'remove, unknown path': () => () => git(repo, 'worktree', 'remove', '--', 'C:/qaboot/none'),
  'add': () => () => git(repo, 'worktree', 'add', '-q', '-b', 'n' + n, `C:/qaboot/n${n}`),
  'prune': () => () => git(repo, 'worktree', 'prune')
}
for (const round of [1, 2]) for (const [name, make] of Object.entries(cases)) {
  const w = target(), act = make(w)
  run('wsl.exe', ['--terminate', 'qarun']); await sleep(5000)
  const before = running(), r = act(); let started = null; const t = Date.now()
  while (Date.now() - t < 8000) { if (running()) { started = Date.now() - t; break } await sleep(400) }
  console.log(`BOOT [${name}] #${round} | before ${before} | code ${r.code} ${r.ms}ms ${JSON.stringify(r.out.slice(0, 110))} | target ${existsSync(w) ? 'there' : 'gone'} | distro ${started === null ? 'STAYS STOPPED' : 'STARTED'}`)
}
console.log('records', readdirSync(repo + '\\.git\\worktrees').join(' ')); const w = target(); run('wsl.exe', ['--terminate', 'qarun']); await sleep(5000); existsSync('\\\\wsl.localhost\\qarun\\srv\\ws\\aa1'); await sleep(3000); console.log('BOOT [control: looking at a sibling folder] | distro', running() ? 'STARTED' : 'STAYS STOPPED'); console.log('BOOT DONE')
