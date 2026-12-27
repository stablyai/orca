// node probe.mjs <label> <helper.js> <shell>: runs the real address check like the Windows side does.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const [label, helper, shell] = process.argv.slice(2)
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const pids = (pattern) =>
  spawnSync('pgrep', ['-f', pattern], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean)
const NEVER = 'sleep 30[0]7'
const QUIET = 'sleep 30[0]8'
const WATCHER = 'new [S]ocket'

function profileHome(profileText) {
  const home = mkdtempSync(join(tmpdir(), 'addr-'))
  const root = join(home, '.local/share/orca/claude-profiles/a1')
  mkdirSync(join(root, 'home'), { recursive: true })
  writeFileSync(join(home, '.bash_profile'), profileText)
  writeFileSync(join(home, '.zprofile'), profileText)
  return { home, root }
}

function check({ home, root }) {
  rmSync(join(root, 'address-checked.json'), { force: true })
  rmSync(join(root, 'address-pending.json'), { force: true })
  writeFileSync(
    join(root, 'profile.json'),
    JSON.stringify({ version: 1, accountId: 'a1', runtime: 'wsl', distro: 'Ubuntu' })
  )
  writeFileSync(
    join(root, 'home/settings.json'),
    JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://proxy.example' } })
  )
  const started = performance.now()
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [helper, home, 'Ubuntu', 'check:address', 'a1'], {
      env: { HOME: home, PATH: '/usr/bin:/bin', SHELL: shell, TMPDIR: tmpdir() }
    })
    let out = ''
    child.stdout.on('data', (chunk) => (out += chunk))
    child.stderr.on('data', (chunk) => (out += ` [${/ERR_\w+/.exec(String(chunk))?.[0] ?? 'stderr'}]`))
    child.stdin.end('{}')
    child.on('close', (code) => resolve(`${out}${code ? ` EXIT ${code}` : ''} ${((performance.now() - started) / 1000).toFixed(1)}s`))
  })
}

const say = (name, text) => console.log(`${label.padEnd(7)}${shell.padEnd(14)}${name.padEnd(26)}${text}`)
const homes = []
const setup = (text) => {
  const made = profileHome(text)
  homes.push(made.home)
  return made
}
try {
  say('no job', await check(setup('true\n')))

  const late = setup('(sleep 3; echo late; echo late >&2; echo ok > "$HOME/wrote") &\n')
  const answer = await check(late)
  await wait(4500)
  say('job writes after 3 s', `${answer}, file ${existsSync(join(late.home, 'wrote'))}`)

  for (const [name, away] of [
    ['only stderr held', '>/dev/null'],
    ['only stdout held', '2>/dev/null']
  ]) {
    const one = setup(`(sleep 3; echo x; echo x >&2; echo ok > "$HOME/wrote") ${away} &\n`)
    const oneAnswer = await check(one)
    await wait(4500)
    say(name, `${oneAnswer}, file ${existsSync(join(one.home, 'wrote'))}`)
    const oneNever = setup(`sleep 3007 ${away} &\n`)
    const neverAnswer = await check(oneNever)
    await wait(500)
    const during = `${pids(NEVER).length} jobs ${pids(WATCHER).length} watchers`
    await wait(5500)
    say(`${name}, no end`, `${neverAnswer}; ${during}; after 6 s ${pids(NEVER).length} jobs ${pids(WATCHER).length} watchers`)
  }

  const never = setup('sleep 3007 &\n')
  const first = performance.now()
  const answers = []
  for (let i = 0; i < 3; i++) {
    answers.push(await check(never))
  }
  const seen = [`after 3: ${pids(NEVER).length} jobs ${pids(WATCHER).length} watchers`]
  while (pids(NEVER).length && performance.now() - first < 40_000) {
    await wait(100)
  }
  seen.push(`jobs gone after ${((performance.now() - first) / 1000).toFixed(1)}s`)
  await wait(500)
  seen.push(`then ${pids(NEVER).length} jobs ${pids(WATCHER).length} watchers`)
  say('job never ends, 3 checks', `${answers.join(', ')}; ${seen.join('; ')}`)

  const quiet = setup('sleep 3008 >/dev/null 2>&1 &\n')
  const quietAnswer = await check(quiet)
  await wait(6500)
  say('job without the pipe', `${quietAnswer}, alive after 6.5s: ${pids(QUIET).length}`)
} finally {
  for (const pid of [...pids(NEVER), ...pids(QUIET)]) {
    process.kill(Number(pid), 'SIGKILL')
  }
  for (const home of homes) {
    rmSync(home, { recursive: true, force: true })
  }
}
