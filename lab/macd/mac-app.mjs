// SCRATCH, CI only: what the parts in app.mjs use to drive the published Orca.app, hidden, with its own CLI and renderer calls.
import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { build } from 'esbuild'
if (process.platform !== 'darwin' || process.env.GITHUB_ACTIONS !== 'true') {
  throw new Error('CI only')
}
const LAB = process.env.LAB,
  { arch } = process,
  HOME = homedir(),
  UD = join(HOME, 'Library/Application Support/orca'),
  APP = '/Applications/Orca.app'
const EXE = join(APP, 'Contents/MacOS/Orca'),
  JOB = 'orca-lab-app',
  DOMAIN = `gui/${process.getuid()}`,
  out = join(LAB, 'results.txt'),
  WORK = join(HOME, 'lab-project')
const POLICIES = ['stable', 'next'].map((c) => join(UD, `bun-aot-staged-helpers-policy-${c}.json`)),
  asset = `orca-daemon-runtime-darwin-${arch}.zst`
const say = (...a) => {
  const l = `${new Date().toISOString().slice(11, 19)} ${a.join(' ')}`
  console.log(l)
  appendFileSync(out, `${l}\n`)
}
let bad = 0
const verdict = (ok, name, d = '') => {
  if (!ok) {
    bad++
  }
  say(
    `${ok ? 'PASS' : 'FAIL'} ${name}${d === '' ? '' : ` | ${String(d).replaceAll('\n', ' / ').slice(0, 700)}`}`
  )
  return ok
}
const sh = (c) =>
  spawnSync('/bin/bash', ['-c', c], { encoding: 'utf8', maxBuffer: 1 << 28 }).stdout.trim()
const until = async (f, ms, step = 500) => {
  const t = Date.now()
  for (;;) {
    const v = await f()
    if (v || Date.now() - t > ms) {
      return v
    }
    await delay(step)
  }
}
const exact = (pid) => {
  if (!Number.isInteger(pid) || pid < 100) {
    throw new Error(`not a process number: ${pid}`)
  }
  return pid
}
const alive = (pid) => {
  try {
    process.kill(exact(pid), 0)
    return true
  } catch {
    return false
  }
}
const plain = {
  HOME,
  USER: process.env.USER,
  LOGNAME: process.env.USER,
  SHELL: '/bin/zsh',
  LANG: 'en_US.UTF-8',
  PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
  TMPDIR: process.env.TMPDIR,
  ORCA_BACKGROUND_LAUNCH: '1',
  ORCA_TELEMETRY_DISABLED: '1',
  DO_NOT_TRACK: '1'
}
function install(v) {
  rmSync(APP, { recursive: true, force: true })
  execFileSync('/usr/bin/ditto', [
    '-x',
    '-k',
    join(LAB, 'dl', v, `Orca-${v}${arch === 'arm64' ? '-arm64' : ''}-mac.zip`),
    '/Applications'
  ])
  installed = version()
  say(`installed ${installed}`)
}
let installed = null
const version = () => sh(`/usr/bin/defaults read ${APP}/Contents/Info CFBundleShortVersionString`)
/** A build numbered below the latest release is offered that release: no row may run on another version unnoticed. */
function sameVersion(when) {
  if (installed && process.argv[2] !== 'updater') {
    const log = join(LAB, 'app-log.txt')
    const got = existsSync(log) ? (readFileSync(log, 'utf8').match(/update_downloaded|quit_and_install_started/g) ?? []).length : 0
    if (version() !== installed || got) {
      verdict(false, `UNANSWERED: the app still is the installed ${installed} ${when}`, `${version()}, update steps in the log: ${got}`)
    }
  }
}
// v1.4.326 as NEW is the control: it reads v4 on both chips.
const control = process.env.NEW === '1.4.326'
const mine = control ? 'macos-daemon-v4' : arch === 'x64' ? 'macos-daemon-v5-x64' : 'macos-daemon-v5',
  other = arch === 'x64' ? 'macos-daemon-v5' : 'macos-daemon-v5-x64'
const policy = (revision, killSwitch, oldKill = true) => {
  mkdirSync(UD, { recursive: true, mode: 0o700 })
  const text = JSON.stringify({
    revision,
    helpers: {
      [mine]: { killSwitch, rolloutPercent: 0 },
      // The other chip's switch, off: this chip must not listen to it.
      [other]: { killSwitch: true, rolloutPercent: 0 },
      // 1.4.326 reads this one.
      ...(!control && { 'macos-daemon-v4': { killSwitch: oldKill, rolloutPercent: 0 } }),
      // Names of a later build, which this one must skip.
      'macos-daemon-v6': { rolloutPercent: 100 },
      'macos-daemon-v6-x64': { rolloutPercent: 100 }
    }
  })
  for (const f of POLICIES) {
    writeFileSync(f, text)
  }
}
async function profile(settings = {}) {
  await stopEverything()
  rmSync(UD, { recursive: true, force: true })
  rmSync(join(HOME, '.orca'), { recursive: true, force: true })
  mkdirSync(UD, { recursive: true, mode: 0o700 })
  const f = join(LAB, 'onboarding.mjs')
  await build({
    entryPoints: ['tests/e2e/desktop/electron-fixtures/e2e-completed-onboarding-profile.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: f,
    logLevel: 'error'
  })
  const p = (await import(f)).getE2ECompletedOnboardingProfile()
  writeFileSync(
    join(UD, 'orca-data.json'),
    JSON.stringify({
      ...p,
      settings: {
        telemetry: { ...p.settings.telemetry, optedIn: false },
        experimentalBunAotRuntime: true,
        // A build numbered below the latest release would download that release in the middle of a row.
        ...(process.argv[2] !== 'updater' && { automaticUpdateMode: 'notify', automaticUpdates: false }),
        ...settings
      }
    })
  )
  if (!existsSync(WORK)) {
    mkdirSync(WORK)
    sh(
      `cd ${WORK} && git init -q && git -c user.name=lab -c user.email=lab@example.invalid commit -q --allow-empty -m x`
    )
  }
}
/** Its own launchd job, so macOS does not treat it as part of the runner. */
async function open(extra = {}) {
  sameVersion('when it is opened')
  extra = { ...(helperUrl && { ORCA_DAEMON_JIT_RUNTIME_URL: helperUrl }), ...extra }
  const job = join(LAB, 'app.plist'),
    log = join(LAB, 'app-log.txt')
  appendFileSync(log, `\n######## open ${new Date().toISOString()} ${JSON.stringify(extra)}\n`)
  sh(`/bin/launchctl bootout ${DOMAIN}/${JOB} 2>/dev/null; sleep 1`)
  writeFileSync(
    job,
    JSON.stringify({
      Label: JOB,
      ProgramArguments: [
        EXE,
        '--remote-debugging-port=9333',
        '--password-store=basic',
        '--use-mock-keychain',
        '-ApplePersistenceIgnoreState',
        'YES'
      ],
      EnvironmentVariables: { ...plain, ...extra },
      RunAtLoad: true,
      AbandonProcessGroup: true,
      ProcessType: 'Interactive',
      StandardOutPath: log,
      StandardErrorPath: log
    })
  )
  execFileSync('/usr/bin/plutil', ['-convert', 'xml1', job])
  const t = Date.now()
  execFileSync('/bin/launchctl', ['bootstrap', DOMAIN, job])
  const ready = await until(
    async () => {
      const r = cli(['worktree', 'list', '--json'], 20_000)
      return r?.ok
    },
    120_000,
    1000
  )
  verdict(
    ready,
    `Orca ${sh(`/usr/bin/defaults read ${APP}/Contents/Info CFBundleShortVersionString`)} starts and answers its CLI`,
    `${Date.now() - t} ms`
  )
}
const appPid = () =>
  Number(
    sh(`/bin/ps axww -o pid=,args= | awk '$2=="${EXE}" && !/--type=/ {print $1}' | head -1`)
  ) || 0
async function quit() {
  const p = appPid()
  if (!p) {
    return
  }
  process.kill(exact(p), 'SIGTERM')
  const gone = await until(() => !alive(p), 40_000)
  verdict(gone, 'the app quits', p)
  await delay(1500)
  sameVersion('after it quit')
}
function cli(args, timeout = 60_000) {
  const r = spawnSync(join(APP, 'Contents/Resources/bin/orca'), args, {
    encoding: 'utf8',
    timeout,
    env: { ...plain },
    cwd: existsSync(WORK) ? WORK : HOME
  })
  try {
    return JSON.parse(r.stdout)
  } catch {
    return { ok: false, raw: `${r.stdout}${r.stderr}`.slice(0, 500) }
  }
}
async function page(code, ms = 120_000) {
  const list = await until(
    async () =>
      (
        await fetch('http://127.0.0.1:9333/json')
          .then((r) => r.json())
          .catch(() => [])
      ).find((t) => t.type === 'page' && !/devtools/.test(t.url)),
    60_000
  )
  if (!list) {
    return { error: 'no page' }
  }
  const ws = new WebSocket(list.webSocketDebuggerUrl)
  await new Promise((ok, no) => {
    ws.onopen = ok
    ws.onerror = no
  })
  const answer = await new Promise((ok) => {
    const t = setTimeout(() => ok({ error: 'no answer' }), ms)
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data)
      if (m.id === 1) {
        clearTimeout(t)
        ok(
          m.result?.exceptionDetails
            ? { error: m.result.exceptionDetails.exception?.description ?? 'threw' }
            : { value: m.result?.result?.value }
        )
      }
    }
    ws.onclose = () => ok({ error: 'closed' })
    ws.send(
      JSON.stringify({
        id: 1,
        method: 'Runtime.evaluate',
        params: { expression: `(async () => (${code}))()`, awaitPromise: true, returnByValue: true }
      })
    )
  })
  ws.close()
  return answer
}
/** Every terminal daemon of this profile: number, runtime, whether launchd owns it. */
function daemons() {
  return sh(`/bin/ps axww -o pid=,ppid=,args=`)
    .split('\n')
    .filter(
      (l) =>
        /daemon-entry/.test(l) &&
        l.includes('.sock') &&
        !l.includes('daemon-relay-entry') &&
        !/\/bin\/(ba)?sh|awk/.test(l)
    )
    .map((l) => {
      const [pid, ppid] = l.trim().split(/\s+/).map(Number)
      return {
        pid,
        runtime: l.includes('--orca-internal-child') ? 'bun' : 'node',
        copy: l.includes('daemon-host/macos/'),
        launchd: ppid === 1 && sh(`/bin/launchctl list | awk '$1==${pid}{print $3}'`)
      }
    })
}
const only = async (what, ms = 90_000) => {
  let d
  await until(() => (d = daemons()).length === 1 && (!what || d[0].runtime === what), ms, 1000)
  return d.length === 1 ? d[0] : { pid: 0, runtime: `${d.length} daemons ${JSON.stringify(d)}` }
}
async function stopEverything() {
  const p = appPid()
  if (p) {
    process.kill(p, 'SIGKILL')
    await delay(1000)
  }
  sh(`/bin/launchctl bootout ${DOMAIN}/${JOB} 2>/dev/null`)
  for (const d of daemons()) {
    process.kill(exact(d.pid), 'SIGKILL')
  }
  for (const p of sh(`/usr/bin/pgrep -x orca-terminal-host`).split('\n').filter(Boolean)) {
    process.kill(exact(Number(p)), 'SIGKILL')
  }
  await delay(1500)
}
const ready = () =>
  sh(`ls -d "${UD}"/daemon-host/macos/*/ready-for 2>/dev/null`).split('\n').filter(Boolean)
const file = (n) => join(LAB, 'shell', n),
  got = (n) => {
    try {
      return readFileSync(file(n), 'utf8').trim()
    } catch {
      return ''
    }
  }
mkdirSync(join(LAB, 'shell'), { recursive: true })
const terms = {}
let helperUrl = ''
const serveHelper = (u) => (helperUrl = u)
async function type(name, text) {
  const r = cli([
    'terminal',
    'send',
    '--terminal',
    terms[name].handle,
    '--text',
    text,
    '--enter',
    '--json'
  ])
  if (!r.ok) {
    say('send failed', name, JSON.stringify(r).slice(0, 300))
  }
  return r.ok
}
async function term(name) {
  const r = await until(
    () => {
      const x = cli(['terminal', 'create', '--worktree', `path:${WORK}`, '--title', name, '--json'])
      return x.ok ? x : (say('create failed', JSON.stringify(x).slice(0, 300)), null)
    },
    60_000,
    3000
  )
  if (!r) {
    verdict(false, `terminal ${name} opens`)
    return
  }
  terms[name] = { handle: r.result.terminal.handle }
  rmSync(file(name), { force: true })
  await delay(1500)
  await type(name, `echo $$ $PPID > ${file(name)}`)
  await until(() => got(name), 30_000)
  terms[name].pid = Number(got(name).split(' ')[0]) || 0
  verdict(terms[name].pid > 0, `terminal ${name} opens and runs what is typed`, got(name))
}
/** After a reopen, a replaced app or a replaced daemon: the same shell, reached through the app again. */
async function same(why) {
  for (const [name, t] of Object.entries(terms)) {
    if (!alive(t.pid)) {
      verdict(
        false,
        `${why}: terminal ${name} is the same shell and takes typing`,
        `shell ${t.pid} is gone`
      )
      continue
    }
    const f = `${name}-again`
    rmSync(file(f), { force: true })
    const found = await until(
      async () => {
        const l = cli(['terminal', 'list', '--json'])
        const hit = (l.result?.terminals ?? []).find(
          (x) => x.title === name || x.handle === t.handle || x.customTitle === name
        )
        if (hit) {
          t.handle = hit.handle
        }
        await type(name, `echo $$ > ${file(f)}`)
        return until(() => got(f), 5000)
      },
      90_000,
      2000
    )
    verdict(
      alive(t.pid) && Number(found) === t.pid,
      `${why}: terminal ${name} is the same shell and takes typing`,
      `was ${t.pid}, answers ${found || 'nothing'}, alive ${alive(t.pid)}`
    )
  }
}
async function heavy(name, tag) {
  rmSync(file('n'), { force: true })
  const t = Date.now()
  await type(
    name,
    `/usr/bin/seq -f %.0f 1 3000000; echo END-${tag}-$((40+2)) ; echo done > ${file('n')}`
  )
  const ok = await until(() => got('n'), 240_000)
  await delay(2000)
  const text = JSON.stringify(
    cli(['terminal', 'read', '--terminal', terms[name].handle, '--limit', '20', '--json']).result ??
      {}
  )
  const exact = ok && text.includes('3000000') && text.includes(`END-${tag}-42`)
  verdict(
    exact,
    `${tag}: 23 MB of output ends exactly`,
    `${Date.now() - t} ms${exact ? '' : ` shell done ${Boolean(ok)}, seen ${text.slice(-500)}`}`
  )
  rmSync(file('i'), { force: true })
  await type(name, `/usr/bin/yes orca`)
  await delay(3000)
  cli(['terminal', 'send', '--terminal', terms[name].handle, '--text', '\x03', '--json'])
  await delay(1000)
  await type(name, `echo stopped > ${file('i')}`)
  verdict(await until(() => got('i'), 30_000), `${tag}: Ctrl-C stops endless output`)
}
async function identity(d, tag) {
  const cs = sh(`/usr/bin/codesign -dvvv +${d.pid} 2>&1`),
    copy = sh(`/bin/ps -ww -o command= -p ${d.pid}`)
  verdict(
    d.copy && d.launchd.startsWith('com.stablyai.orca.terminal.'),
    `${tag}: launchd runs the daemon from the profile's copy`,
    `${d.runtime} ${d.launchd}`
  )
  verdict(
    /Identifier=com\.stablyai\.orca\n/.test(`${cs}\n`) && /TeamIdentifier=(?!not set)/.test(cs),
    `${tag}: the live process is signed as Orca`,
    `${/TeamIdentifier=.*/.exec(cs)?.[0]} ${/CDHash=.*/.exec(cs)?.[0]}`
  )
  say(`${tag}: ${copy.slice(0, 260)}`)
  say(
    `${tag}: footprint ${sh(`sudo /usr/bin/footprint -p ${d.pid} 2>/dev/null | grep -m1 -i 'footprint:'`)}`
  )
}
const download = async () => {
  const t = Date.now()
  const r = await until(() => ready()[0], 240_000, 1000)
  verdict(
    r,
    'the app downloads and checks the published file by itself',
    `${Date.now() - t} ms after ready`
  )
  if (r) {
    say('ready-for:', readFileSync(r, 'utf8').replaceAll('\n', ' '))
    verdict(!/quarantine/.test(sh(`/usr/bin/xattr -lr "${join(r, '..')}"`)), 'no quarantine mark')
  }
  return r
}
const restart = async () => {
  const r = await page('window.api.pty.management.restart()')
  let v = r.value
  if (v?.reason === 'confirmation-required') {
    v = (await page(`window.api.pty.management.restart(${JSON.stringify(v.adoptedNonce)})`)).value
  }
  say('restart terminals:', JSON.stringify(v ?? r))
  return v?.success
}
const forget = () => {
  for (const k of Object.keys(terms)) {
    delete terms[k]
  }
}
export const failures = () => bad
export {
  LAB,
  HOME,
  UD,
  APP,
  EXE,
  DOMAIN,
  WORK,
  asset,
  say,
  verdict,
  sh,
  until,
  exact,
  alive,
  install,
  policy,
  profile,
  open,
  appPid,
  quit,
  cli,
  page,
  daemons,
  only,
  stopEverything,
  ready,
  file,
  got,
  terms,
  type,
  term,
  same,
  heavy,
  identity,
  download,
  restart,
  forget,
  mine,
  serveHelper
}
