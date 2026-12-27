import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { captureLoginShellEnvironment } from '../../src/main/shell-environment/login-shell-environment'
import { adoptLoginShellAgentHomes } from '../../src/main/agent-hooks/installation/agent-home-login-shell'

const [version, shell, kind] = process.argv.slice(2)
const PATH = '/usr/bin:/bin'
const home = mkdtempSync(join(tmpdir(), 'login-'))
const profile = `sleep 60 &\necho "$! $$" >> "$HOME/pids"\nexport FROM_PROFILE=yes GROK_HOME=/tmp/grok KIRO_HOME=/tmp/kiro\n`
for (const name of ['.bash_profile', '.zprofile']) {
  writeFileSync(join(home, name), profile)
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const ids = (pid: number): string => {
  try {
    return execFileSync('ps', ['-o', 'pgid=,sid=,tty=,stat=', '-p', String(pid)], { encoding: 'utf8', env: { PATH } }).trim()
  } catch {
    return 'gone'
  }
}
const alive = (pid: number): boolean => {
  const state = ids(pid)
  return state !== 'gone' && !/\sZ/.test(state)
}
async function main(): Promise<void> {
  const start = Date.now()
  let answer = 'still waiting'
  const done = (text: string): void => {
    answer = `${text} after ${Date.now() - start} ms`
  }
  if (kind === 'homes') {
    const env: NodeJS.ProcessEnv = { HOME: home, PATH, SHELL: shell }
    process.env.SHELL = shell
    process.env.HOME = home
    void adoptLoginShellAgentHomes(env).then(() => done(`homes ${env.GROK_HOME ?? 'lost'} ${env.KIRO_HOME ?? 'lost'}`))
  } else {
    void captureLoginShellEnvironment({ shellOverride: shell, env: { HOME: home, PATH }, timeoutMs: 10_000 }).then((r) =>
      done(`${r.status} ${r.env.FROM_PROFILE ?? 'no variable'}`)
    )
  }
  await sleep(1_000)
  const rows = existsSync(join(home, 'pids')) ? readFileSync(join(home, 'pids'), 'utf8').trim().split('\n') : []
  const programs = rows.map((row) => ({ pid: Number(row.split(' ')[0]), shell: Number(row.split(' ')[1]), gone: null as number | null }))
  const first = programs.map((p) => `sleep ${p.pid} of shell ${p.shell}: pgid sid tty stat = ${ids(p.pid)}`)
  while (Date.now() - start < 25_000 && programs.some((p) => p.gone === null)) {
    for (const p of programs) {
      if (p.gone === null && !alive(p.pid)) {
        p.gone = Date.now() - start
      }
    }
    await sleep(100)
  }
  console.log(`RESULT ${version} ${shell} ${kind}: ${answer}; ` + programs.map((p, i) => `${first[i]}, ${p.gone === null ? 'ALIVE after 25 s' : `gone after ${p.gone} ms`}`).join(' | '))
  for (const p of programs) {
    if (alive(p.pid)) {
      process.kill(p.pid, 'SIGKILL')
    }
  }
  rmSync(home, { recursive: true, force: true })
  process.exit(0)
}
void main()
