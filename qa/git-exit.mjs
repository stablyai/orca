// exit code and stderr of `git worktree remove` in the distro, as Windows sees them; no Orca involved
import { spawnSync } from 'node:child_process'
import { mkdirSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'
const D = 'qarun', OUT = process.env.QA_OUT ?? '.', env = { WSL_UTF8: '1' }
for (const k of ['SystemRoot', 'windir', 'SystemDrive', 'PATH', 'Path', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'ProgramFiles', 'ProgramData', 'ComSpec']) if (process.env[k]) env[k] = process.env[k]
mkdirSync(OUT, { recursive: true })
const log = (s) => { const l = `${new Date().toISOString().slice(11, 23)} ${s}`; console.log(l); appendFileSync(join(OUT, 'log.txt'), l + '\n') }
const wsl = (args, input = '') => { const r = spawnSync('wsl.exe', args, { env, input, encoding: 'utf8', timeout: 60000, windowsHide: true }); return { code: r.status, stdout: r.stdout, stderr: r.stderr } }
const sh = (s, user = 'u') => { const r = wsl(['-d', D, '-u', user, '--cd', '/', '--exec', 'bash', '-s'], s + '\n'); return `${r.stdout}${r.stderr}`.trim() }
const B = '/home/u/gx', R = `${B}/repo`
log('git ' + sh('git --version; id -un; locale -a | tr "\\n" " "'))
let n = 0
/** a fresh repo and workspace, everything committed: a.txt, aaa/1.txt, rooted/r.txt, zzz/9.txt */
const fresh = (more = '', root = '') => { const O = `${B}/w${++n}`; sh(`mkdir -p ${B}; [ -d ${R} ] || { mkdir -p ${R}/aaa ${R}/rooted ${R}/zzz; cd ${R}; git init -q -b main; echo base > a.txt; echo 1 > aaa/1.txt; echo r > rooted/r.txt; echo 9 > zzz/9.txt; git add -A; git -c user.name=qa -c user.email=qa@example.invalid commit -qm base; }; git -C ${R} worktree add -q -b w${n} ${O}; cd ${O}; ${more}`); if (root) sh(`cd ${O}; ${root}`, 'root'); return O }
const rooted = 'chown -R root:root rooted; chmod 755 rooted'
const cases = [
  ['control: clean', '', '', []],
  ['root-owned folder, all committed', '', rooted, []],
  ['root-owned folder, all committed, again', '', rooted, []],
  ['root-owned folder with --force', '', rooted, ['--force']],
  ['root-owned folder and an untracked file', 'echo NEW > new.txt', rooted, []],
  ['refusal: untracked file', 'echo NEW > new.txt', '', []],
  ['refusal: uncommitted edit', 'echo EDIT >> a.txt', '', []],
  ['refusal: locked', 'git worktree lock .', '', []],
  ['refusal: HEAD of the record gone', '', 'rm $(cat .git | cut -c9-)/HEAD', []],
  ['refusal: record gone', '', 'rm -rf $(cat .git | cut -c9-)', []],
  ['parent folder not writable', '', 'P=/home/u/gx; chown root:root $P; chmod 755 $P', []],
]
for (const [name, more, root, flags] of cases) for (const pre of [[], ['env', 'LC_ALL=en_US.UTF-8']]) {
  if (pre.length && !/root-owned folder, all committed$|untracked file$/.test(name)) continue
  const O = fresh(more, root), before = sh(`cd ${O} && find . | sort | tr '\\n' ' '; git status --porcelain 2>&1`)
  const r = wsl(['-d', D, '--exec', ...pre, 'git', '-C', R, 'worktree', 'remove', ...flags, O])
  log(`REPORT ${name}${pre.length ? ', LC_ALL set' : ''} | ${JSON.stringify(r)} | before ${JSON.stringify(before)} | left ${JSON.stringify(sh(`cd ${O} 2>&1 && find . | sort | tr '\\n' ' '`, 'root'))} | listed ${sh(`git -C ${R} worktree list`).includes(O + ' ')}`)
  sh(`chown u: ${B}`, 'root')
}
log('DONE'); process.exit(0)
