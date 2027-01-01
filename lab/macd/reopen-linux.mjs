// SCRATCH, CI only: RULE.txt REOPEN. After quit and reopen, which terminals take typing, from the CLI and in the window?
import { spawn, spawnSync } from 'node:child_process'
import {
  appendFileSync,
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { build } from 'esbuild'

if (process.platform !== 'linux' || process.env.GITHUB_ACTIONS !== 'true') {
  throw new Error('CI only')
}
const { LAB, VERSION } = process.env
const ROUNDS = 6
const HOME = homedir()
const UD = join(HOME, '.config/orca')
const WORK = join(HOME, 'lab-project')
const SHELLS = join(LAB, 'shell')
mkdirSync(SHELLS, { recursive: true })
const sh = (c) => spawnSync('/bin/bash', ['-c', c], { encoding: 'utf8' }).stdout.trim()
const CLI = sh("dpkg -L orca-ide | grep -m1 '/resources/bin/orca-ide$'")
const EXE = join(CLI, '../../../orca-ide')
const env = { ...process.env, ORCA_BACKGROUND_LAUNCH: '1', ORCA_TELEMETRY_DISABLED: '1' }
delete env.GITHUB_TOKEN

let bad = 0
const say = (...a) => {
  const line = `${new Date().toISOString().slice(11, 23)} ${a.join(' ')}`
  console.log(line)
  appendFileSync(join(LAB, 'results.txt'), `${line}\n`)
}
const verdict = (ok, name, detail = '') => {
  bad += ok ? 0 : 1
  say(ok ? 'PASS' : 'FAIL', name, '|', detail)
}
async function until(f, ms, step = 250) {
  const end = Date.now() + ms
  for (;;) {
    const v = await f()
    if (v || Date.now() > end) {
      return v
    }
    await delay(step)
  }
}
const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
function cli(...args) {
  const r = spawnSync(CLI, [...args, '--json'], {
    encoding: 'utf8',
    timeout: 30_000,
    env,
    cwd: WORK
  })
  try {
    return JSON.parse(r.stdout)
  } catch {
    return { ok: false, raw: `${r.stdout}${r.stderr}`.slice(0, 300) }
  }
}
const list = () => cli('terminal', 'list').result?.terminals ?? []
const ps = (needle) =>
  sh('ps axww -o pid=,args=')
    .split('\n')
    .filter((l) => needle(l))
    .map((l) => Number(l.trim().split(/\s+/)[0]))
const appPid = () =>
  ps((l) => l.includes(EXE) && l.includes('--remote-debugging-port') && !l.includes('--type='))[0]
const services = () =>
  ps((l) => l.includes('daemon-entry') && l.includes('.sock') && !l.includes('daemon-relay-entry'))

async function open() {
  const log = openSync(join(LAB, 'app-log.txt'), 'a')
  spawn(EXE, ['--remote-debugging-port=9333', '--password-store=basic'], {
    detached: true,
    stdio: ['ignore', log, log],
    env
  }).unref()
  closeSync(log)
  const ready = await until(() => cli('worktree', 'list').ok, 120_000, 500)
  if (!ready) {
    throw new Error('the app does not answer its CLI')
  }
}
async function quit() {
  const pid = appPid()
  process.kill(pid, 'SIGTERM')
  if (!(await until(() => !alive(pid), 40_000))) {
    throw new Error('the app does not quit')
  }
  await delay(1500)
}

const answer = (name) => {
  try {
    return Number(readFileSync(join(SHELLS, name), 'utf8').trim()) || 0
  } catch {
    return 0
  }
}
let count = 0
const probe = () => {
  const name = `a${++count}`
  return { name, text: `echo $$ > ${join(SHELLS, name)}` }
}
const code = (r) => (r.ok ? `ok accepted=${r.result?.send?.accepted}` : (r.error?.code ?? r.raw))

/** One send a second until the shell answers or the time is over. */
async function sendUntil(handle, ms) {
  const from = Date.now()
  const codes = []
  for (;;) {
    const p = probe()
    const r = cli('terminal', 'send', '--terminal', handle, '--text', p.text, '--enter')
    codes.push(code(r))
    const pid = r.ok ? await until(() => answer(p.name), 5000) : 0
    if (pid || Date.now() - from > ms) {
      return { pid, ms: Date.now() - from, sends: codes.length, codes: [...new Set(codes)] }
    }
    await delay(1000)
  }
}

async function page(steps) {
  const target = await until(
    async () =>
      (
        await fetch('http://127.0.0.1:9333/json').then(
          (r) => r.json(),
          () => []
        )
      ).find((t) => t.type === 'page' && !t.url.startsWith('devtools')),
    20_000
  )
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((ok, no) => {
    ws.onopen = ok
    ws.onerror = no
  })
  const waiting = new Map()
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data)
    waiting.get(m.id)?.(m.result ?? { error: m.error })
  }
  let id = 0
  const call = (method, params = {}) =>
    new Promise((ok) => {
      waiting.set(++id, ok)
      ws.send(JSON.stringify({ id, method, params }))
    })
  try {
    return await steps(call)
  } finally {
    ws.close()
  }
}
/** Keys go to the tab on screen through the browser's own input path, as a person's would. */
async function typeInWindow(row, ms) {
  const shown = cli('terminal', 'switch', '--terminal', row.handle)
  const p = probe()
  const from = Date.now()
  const pane = await page(async (call) => {
    await call('Emulation.setFocusEmulationEnabled', { enabled: true })
    const focus = `(() => {
      const box = document.querySelector('.terminal-pane-root[data-terminal-tab-id="${row.tabId}"]') ??
        document.querySelector('[data-terminal-tab-id="${row.tabId}"]')
      const input = box?.querySelector('textarea.xterm-helper-textarea')
      input?.focus()
      const at = box?.getBoundingClientRect()
      return { mounted: Boolean(box), focused: Boolean(input) && document.activeElement === input,
        size: at ? [Math.round(at.width), Math.round(at.height)] : null, pty: box?.querySelector('[data-pty-id]')?.dataset.ptyId }
    })()`
    const look = async () =>
      (await call('Runtime.evaluate', { expression: focus, returnByValue: true })).result?.value
    const seen = await until(async () => {
      const v = await look()
      return v?.focused && v.pty ? v : null
    }, 15_000)
    if (!seen) {
      return look()
    }
    await call('Input.insertText', { text: p.text })
    for (const type of ['keyDown', 'keyUp']) {
      await call('Input.dispatchKeyEvent', {
        type,
        key: 'Enter',
        code: 'Enter',
        windowsVirtualKeyCode: 13,
        ...(type === 'keyDown' && { text: '\r' })
      })
    }
    return seen
  })
  const pid = await until(() => answer(p.name), ms)
  return { pid, ms: Date.now() - from, navigated: shown.result?.focus?.navigated, pane }
}

const short = (row, now) =>
  row && {
    handle: row.handle.slice(0, 13),
    pty: row.ptyId?.slice(-8),
    title: row.title,
    connected: row.connected,
    writable: row.writable,
    verdict: row.verdict,
    live: row.ptyId === now
  }

async function create() {
  const made = await until(
    () => {
      const r = cli('terminal', 'create', '--worktree', `path:${WORK}`, '--title', 'live')
      return r.ok ? r.result.terminal.handle : null
    },
    60_000,
    3000
  )
  const first = await sendUntil(made, 30_000)
  const row = list().find((t) => t.handle === made || (t.title === 'live' && t.connected))
  if (!first.pid || !row?.ptyId) {
    throw new Error(`no terminal: ${JSON.stringify({ first, row })}`)
  }
  return { ...row, shell: first.pid }
}

async function round(n) {
  const last = n === ROUNDS - 1
  await quit()
  for (const pid of services()) {
    process.kill(pid, 'SIGTERM')
    await until(() => !alive(pid), 20_000)
  }
  await open()
  await delay(3000)
  await quit()
  await open()
  const live = await create()
  const [service] = services()
  await delay(2000)
  await quit()
  await delay(4000)
  await open()
  const rows = await until(() => {
    const all = list()
    return all.some((t) => t.ptyId === live.ptyId) ? all : null
  }, 30_000)
  const now = rows?.find((t) => t.ptyId === live.ptyId)
  say('ROWS', n, JSON.stringify((rows ?? list()).map((r) => short(r, live.ptyId))))
  const keptService = services()[0] === service && alive(live.shell)
  // What keep.mjs did: the first tab of that name.
  const byName = rows?.find((t) => t.title === 'live')
  say('OLD LOOKUP', n, JSON.stringify(short(byName, live.ptyId)))
  const sent = now ? await sendUntil(now.handle, 90_000) : { pid: 0, codes: ['not listed'] }
  verdict(
    keptService && sent.pid === live.shell,
    `A ${n}: the CLI types into the live shell`,
    JSON.stringify({ shell: live.shell, keptService, ...sent })
  )
  const typed = now ? await typeInWindow(now, 30_000) : { pid: 0 }
  verdict(
    typed.pid === live.shell,
    `D ${n}: a person types into the live shell in the window`,
    JSON.stringify(typed)
  )
  const stale = list().find((t) => t.title === 'live' && t.ptyId !== live.ptyId)
  if (!stale) {
    verdict(n === 0, `UNANSWERED unless round 0: there is an old tab of that name`)
    return
  }
  const old = await sendUntil(stale.handle, last ? 180_000 : 10_000)
  say('STALE', n, JSON.stringify({ row: short(stale, live.ptyId), ...old }))
  if (last) {
    const person = await typeInWindow(stale, 30_000)
    say('STALE IN WINDOW', JSON.stringify(person))
    const same = list().find((t) => t.tabId === stale.tabId)
    say('STALE ROW AFTER', JSON.stringify(short(same, live.ptyId)))
    say(
      'STALE BY CLI AFTER',
      JSON.stringify(same ? await sendUntil(same.handle, 20_000) : 'not listed')
    )
  }
}

mkdirSync(UD, { recursive: true, mode: 0o700 })
const profile = join(LAB, 'onboarding.mjs')
await build({
  entryPoints: ['tests/e2e/desktop/electron-fixtures/e2e-completed-onboarding-profile.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: profile,
  logLevel: 'error'
})
const p = (await import(profile)).getE2ECompletedOnboardingProfile()
writeFileSync(
  join(UD, 'orca-data.json'),
  JSON.stringify({
    ...p,
    settings: {
      telemetry: { ...p.settings.telemetry, optedIn: false },
      automaticUpdateMode: 'notify',
      automaticUpdates: false
    }
  })
)
if (!existsSync(WORK)) {
  mkdirSync(WORK)
  sh(
    `cd ${WORK} && git init -q && git -c user.name=lab -c user.email=lab@example.invalid commit -q --allow-empty -m x`
  )
}
say('########', VERSION, 'installed', sh("dpkg-query -W -f '${Version}' orca-ide"))
let done = 0
try {
  await open()
  say('repo', JSON.stringify(cli('repo', 'add', '--path', WORK).ok))
  for (; done < ROUNDS; done++) {
    await round(done)
  }
} catch (error) {
  say('ERROR', error.stack)
}
verdict(done === ROUNDS, 'UNANSWERED unless true: all rounds ran', done)
rmSync(join(LAB, 'logs'), { recursive: true, force: true })
if (existsSync(join(UD, 'logs'))) {
  cpSync(join(UD, 'logs'), join(LAB, 'logs'), { recursive: true })
}
for (const pid of [appPid(), ...services()].filter(Boolean)) {
  process.kill(pid, 'SIGKILL')
}
process.exit(bad ? 1 : 0)
