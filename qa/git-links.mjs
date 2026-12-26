// #83364: what each Git makes of the other one's worktree links, and core.fileMode of a new repository on the Windows drive. Plain Git only, no Orca, throwaway distros
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
const { log } = q, ROOT = 'C:\\qalinks', R = `${ROOT}\\repo`, X = `${R}\\.git\\worktrees`, me = ['-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid']
const run = (f, a, input) => { const r = spawnSync(f, a, { input, encoding: 'utf8', timeout: 60000, windowsHide: true, env: { ...process.env, WSL_UTF8: '1' } }); return `exit ${r.status}${r.error ? ' ' + r.error.code : ''} | ${`${r.stdout ?? ''}${r.stderr ?? ''}`.replaceAll('\0', '').trim().replace(/\r?\n/g, ' // ') || '(no output)'}` }
const win = (dir, ...a) => run('git', ['-C', dir, ...me, ...a]), wsl = (s, d = 'qarun') => run('wsl.exe', ['-d', d, '-u', 'u', '--', 'bash', '-s'], s + '\n'), say = (n, r) => log(`RESULT ${n}: ${r}`)
const records = () => readdirSync(X).map((n) => `${n}: gitdir=${readFileSync(join(X, n, 'gitdir'), 'utf8').trim()} HEAD=${readFileSync(join(X, n, 'HEAD'), 'utf8').trim()} locked=${existsSync(join(X, n, 'locked'))}`).join(' ; ')
mkdirSync(q.out, { recursive: true }); mkdirSync(R, { recursive: true })
try {
  say('versions', `Windows ${run('git', ['--version'])} ; WSL ${wsl('git --version; id -un; uname -r; grep /mnt/c /proc/mounts; cat /etc/wsl.conf')}`)
  log('init ' + win(R, 'init', '-b', 'main')); writeFileSync(join(R, 'a.txt'), 'one\n'); log('commit ' + win(R, 'add', '-A') + win(R, 'commit', '-m', 'one')); const c = run('git', ['-C', R, 'rev-parse', 'HEAD']).split('| ')[1]
  let safe = ''; const add = () => wsl(`git ${safe}-C /mnt/c/qalinks/repo worktree add ~/wt -b feature`); let r = add(); log('WSL worktree add ' + r); if (/dubious/.test(r)) { safe = '-c safe.directory=* '; log('SETUP: ownership refused, safe.directory=* given to WSL Git for the whole check'); log(wsl(`git config --global safe.directory '*'`)); r = add(); log(r) }
  log('records ' + records()); say('detach by Git for Windows', run('git', [`--git-dir=${X}\\wt`, 'update-ref', '--no-deref', 'HEAD', c, c])); say('worktree add by Git for Windows', win(R, 'worktree', 'add', '--', `${ROOT}\\wt-win`, 'feature')); log('records ' + records()); log('.git of wt-win: ' + readFileSync(`${ROOT}\\wt-win\\.git`, 'utf8').trim())
  say('A, WSL Git in wt-win', wsl('cd /mnt/c/qalinks/wt-win; echo "[status]"; git status; echo "exit $?"; echo "[rev-parse]"; git rev-parse HEAD; echo "exit $?"'))
  say('B status', win(`${ROOT}\\wt-win`, 'status')); writeFileSync(`${ROOT}\\wt-win\\b.txt`, 'two\n'); say('B commit', win(`${ROOT}\\wt-win`, 'add', '-A') + ' ; ' + win(`${ROOT}\\wt-win`, 'commit', '-m', 'two')); say('B worktree list', win(`${ROOT}\\wt-win`, 'worktree', 'list', '--porcelain')); say('B worktree list, short', win(`${ROOT}\\wt-win`, 'worktree', 'list'))
  say('C, WSL Git in ~/wt, first commit ' + c, wsl('cd ~/wt; echo "[status]"; git status; echo "[HEAD]"; git rev-parse HEAD; echo "[branch]"; git symbolic-ref HEAD; echo "[porcelain]"; git status --porcelain; echo "[list]"; git worktree list'))
  const prune = (t) => { say(`D ${t}, Git for Windows`, win(R, 'worktree', 'prune', '-n', '-v', '--expire', 'now')); say(`D ${t}, WSL Git`, wsl('git -C /mnt/c/qalinks/repo worktree prune -n -v --expire now')) }
  prune('unlocked'); writeFileSync(join(X, 'wt', 'locked'), 'kept by QA\n'); prune('wt locked'); log('records after the dry runs ' + records())
} catch (e) { log('CASE THREW ' + e.stack) }
// core.fileMode: the ordinary mount, then with metadata; the distro restarted in between
try {
  const D = 'qastop', init = (n) => wsl(`mkdir -p /mnt/c/qalinks/${n} && cd /mnt/c/qalinks/${n} && git init -q . ; git config --show-origin core.fileMode; grep ' /mnt/c ' /proc/mounts`, D)
  say('fileMode, WSL Git, ordinary mount', init('fm-plain')); log('wsl.conf ' + run('wsl.exe', ['-d', D, '-u', 'root', '--', 'bash', '-s'], `printf '\\n[automount]\\noptions = "metadata"\\n' >> /etc/wsl.conf; cat /etc/wsl.conf\n`)); log('stop ' + await q.stopDistro(D)); say('fileMode, WSL Git, metadata mount', init('fm-meta'))
  mkdirSync(`${ROOT}\\fm-win`); log('init ' + win(`${ROOT}\\fm-win`, 'init')); say('fileMode, Git for Windows', win(`${ROOT}\\fm-win`, 'config', '--show-origin', 'core.fileMode')); say('fileMode, WSL Git with metadata in the repository of Git for Windows', wsl('cd /mnt/c/qalinks/fm-win && git config core.fileMode', D))
} catch (e) { log('CASE THREW ' + e.stack) }
