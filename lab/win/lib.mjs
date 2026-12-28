// LAB ONLY, disposable CI machine: drives the installed release of Orca for Windows.
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import { createConnection } from 'node:net'
import { join } from 'node:path'
import { _electron as electron } from 'playwright'
if (!process.env.GITHUB_ACTIONS) {
  process.exit(9)
}
export const LAB = 'C:\\wd3'
export const APP = join(process.env.LOCALAPPDATA, 'Programs', 'Orca')
export const EXE = join(APP, 'Orca.exe')
export const RUNTIME = join(APP, 'resources', 'runtime', 'bun-aot', 'orca-runtime.exe')
const T0 = Date.now()
export const say = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(1).padStart(7), ...a)
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export const j = (v, n = 1500) => (JSON.stringify(v) ?? '').slice(0, n)
export const tally = { good: 0, bad: 0 }
export const check = async (name, f) => {
  const t = Date.now()
  try {
    const r = await f()
    tally.good++
    say(`PASS ${name}`, `${Date.now() - t} ms`, j(r))
    return r
  } catch (e) {
    tally.bad++
    say(`FAIL ${name}`, `${Date.now() - t} ms`, String(e.stack ?? e).slice(0, 1800))
    return null
  }
}
export const need = (c, m) => {
  if (!c) {
    throw new Error(m)
  }
}
export const until = async (n, f, ms = 40000, step = 200) => {
  const end = Date.now() + ms
  let last
  while (Date.now() < end) {
    try {
      const v = await f()
      if (v) {
        return v
      }
    } catch (e) {
      last = e
    }
    await sleep(step)
  }
  throw new Error(`timeout: ${n} ${last?.message ?? ''}`)
}
export const ps = (script, ms = 120000) => {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    timeout: ms,
    windowsHide: true,
    maxBuffer: 1 << 28
  })
  return r.stdout.trim()
}
const list = (t) => (t ? [JSON.parse(t)].flat() : [])
export const procs = () =>
  list(
    ps(
      `Get-CimInstance Win32_Process | select @{n='pid';e={$_.ProcessId}},@{n='ppid';e={$_.ParentProcessId}},@{n='name';e={$_.Name}},@{n='exe';e={$_.ExecutablePath}},@{n='cmd';e={$_.CommandLine}},@{n='ws';e={$_.WorkingSetSize}},@{n='priv';e={$_.PrivatePageCount}},@{n='born';e={([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()}} | ConvertTo-Json -Compress`
    )
  )
export const tree = (all, root) => {
  const out = all.filter((p) => p.pid === root)
  for (let i = 0; i < out.length; i++) {
    out.push(
      ...all.filter((p) => p.ppid === out[i].pid && p.born >= out[i].born && !out.includes(p))
    )
  }
  return out
}
export const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e.code === 'EPERM'
  }
}
export const kill = (pid, whole = false) =>
  spawnSync('taskkill', ['/F', ...(whole ? ['/T'] : []), '/PID', String(pid)], {
    windowsHide: true,
    encoding: 'utf8'
  })
export const sha = (f) => createHash('sha256').update(fs.readFileSync(f)).digest('hex')
export const signature = (f) =>
  JSON.parse(
    ps(
      `$s=Get-AuthenticodeSignature -LiteralPath '${f}'; @{status="$($s.Status)";signer=$s.SignerCertificate.Subject;stamp=[bool]$s.TimeStamperCertificate} | ConvertTo-Json -Compress`
    )
  )
export const install = (setup, args = ['/S']) => {
  const t = Date.now()
  const r = spawnSync(setup, args, { timeout: 420000, encoding: 'utf8' })
  const blocked = join(process.env.LOCALAPPDATA, 'Orca', 'update-blocked.txt')
  return {
    exit: r.status ?? String(r.error),
    seconds: Math.round((Date.now() - t) / 1000),
    version: appVersion(),
    blocked: fs.existsSync(blocked) ? fs.readFileSync(blocked, 'utf16le') : null
  }
}
export const appVersion = () => {
  try {
    return JSON.parse(
      fs.readFileSync(join(APP, 'resources/app.asar.unpacked/out/package.json'), 'utf8')
    ).version
  } catch {
    return null
  }
}
// The switch, only ever as this profile's cached copy of the policy; the revision outranks the public file.
export const setSwitch = (ud, arm, revision = 1_000_000) =>
  ['stable', 'next'].forEach((c) =>
  fs.writeFileSync(
    join(ud, `bun-aot-staged-helpers-policy-${c}.json`),
    JSON.stringify({
      revision,
      helpers:
        arm === 'bun'
          ? {
              'windows-daemon-v3': { rolloutPercent: 0 },
              'windows-daemon-v4': { rolloutPercent: 0 }
            }
          : arm === 'killed'
            ? { 'windows-daemon-v3': { killSwitch: true, rolloutPercent: 0 } }
            : {}
    })
  ))
let made = 0
export const newProfile = (arm, settings = {}) => {
  const ud = join(LAB, 'p', `${++made}-${arm}-${randomUUID().slice(0, 4)}`)
  fs.mkdirSync(join(ud, 'home'), { recursive: true })
  setSwitch(ud, arm)
  // Both arms opted in, so every other helper is the same and only the terminal daemon differs.
  fs.writeFileSync(
    join(ud, 'orca-data.json'),
    JSON.stringify({
      settings: {
        defaultTuiAgent: 'blank',
        experimentalBunAotRuntime: true,
        uiLanguage: 'en',
        sidebarSectionsIntro: 'dismissed',
        ...settings,
        telemetry: { optedIn: false, installId: randomUUID(), existedBeforeTelemetryRelease: false }
      },
      onboarding: { flowVersion: 4, closedAt: 1, outcome: 'completed', lastCompletedStep: 5 },
      ui: {
        featureTipsSeenIds: [
          'chat-ui-here',
          'chat-ui-here-rollout-v1',
          'chat-ui-here-v2',
          'bots-teammate',
          'voice-dictation',
          'orca-cli',
          'cmd-j-palette',
          'agent-session-search'
        ],
        contextualToursAutoEligible: false,
        contextualToursSeenIds: [
          'workspace-board',
          'browser',
          'browser-extensions',
          'tasks',
          'automations',
          'workspace-creation'
        ],
        browserImportHintHidden: true,
        worktreeCardsIntroNoticeSeen: true
      },
      repos: []
    })
  )
  return ud
}
export class Orca {
  constructor(ud, exe = EXE) {
    this.ud = ud
    this.exe = exe
    this.log = ''
    this.proj = join(ud, 'proj')
    fs.mkdirSync(this.proj, { recursive: true })
  }
  async open() {
    const { ELECTRON_RUN_AS_NODE: _r, CODEX_HOME: _c, ...env } = process.env
    const home = fs.realpathSync.native(join(this.ud, 'home'))
    this.openedAt = Date.now()
    this.app = await electron.launch({
      executablePath: this.exe,
      args: [],
      timeout: 120000,
      env: {
        ...env,
        ORCA_E2E_USER_DATA_DIR: this.ud,
        ORCA_E2E_HOME_DIR: home,
        HOME: home,
        USERPROFILE: home,
        ORCA_BACKGROUND_LAUNCH: '1',
        ORCA_TELEMETRY_DISABLED: '1',
        DO_NOT_TRACK: '1'
      }
    })
    for (const s of ['stdout', 'stderr']) {
      this.app.process()[s]?.on('data', (d) => (this.log += d))
    }
    this.page = await this.app.firstWindow({ timeout: 120000 })
    this.windowMs = Date.now() - this.openedAt
    this.main = await this.app.evaluate(() => process.pid)
    await until(
      'runtime answers',
      async () => this.meta().pid === this.main && this.rpc('status.get'),
      90000
    )
    await this.rpc('repo.add', { path: this.proj, kind: 'folder' }).catch(() => {})
    this.wt = await until(
      'workspace',
      async () =>
        (await this.rpc('worktree.list', {})).worktrees.find((w) => j(w, 1e5).includes('proj'))?.id
    )
    return this
  }
  /** The app's own quit; the daemon must outlive it. */
  async quit() {
    const pid = this.main
    this.app.evaluate(({ app }) => app.quit()).catch(() => {})
    let forced = false
    await until('app exit', () => !alive(pid), 45000).catch(() => {
      forced = true
      kill(pid)
    })
    this.app.close().catch(() => {})
    await sleep(1000)
    return { forced }
  }
  meta() {
    return JSON.parse(fs.readFileSync(join(this.ud, 'orca-runtime.json'), 'utf8'))
  }
  stream(method, params, onLine, ms) {
    const m = this.meta()
    const s = createConnection(m.transports.find((t) => t.kind === 'named-pipe').endpoint)
    let b = ''
    const done = new Promise((ok, no) => {
      const t = ms && setTimeout(() => (s.destroy(), no(new Error(`timeout ${method}`))), ms)
      const end = (e) => (clearTimeout(t), s.destroy(), e ? no(e) : ok())
      s.on('connect', () =>
        s.write(`${JSON.stringify({ id: randomUUID(), authToken: m.authToken, method, params })}\n`)
      )
      s.on('error', end)
      s.on('close', () => end(new Error(`closed ${method}`)))
      s.setEncoding('utf8')
      s.on('data', (d) => {
        const l = (b + d).split('\n')
        b = l.pop()
        for (const x of l) {
          const v = JSON.parse(x)
          if (!v._keepalive && onLine(v)) {
            return end()
          }
        }
      })
    })
    return { done, stop: () => s.destroy() }
  }
  async rpc(method, params = null, ms = 30000) {
    let r
    await this.stream(method, params, (x) => ((r = x), true), ms).done
    if (!r.ok) {
      throw new Error(`${method} ${j(r.error, 500)}`)
    }
    return r.result
  }
  records() {
    const d = join(this.ud, 'daemon')
    return fs
      .readdirSync(d)
      .filter((f) => /^daemon-v\d+\.pid$/.test(f))
      .map((f) => ({
        file: f,
        at: fs.statSync(join(d, f)).mtimeMs,
        ...JSON.parse(fs.readFileSync(join(d, f), 'utf8'))
      }))
  }
  /** What really runs the terminals, read from the live process and not from settings. */
  daemon(all = procs()) {
    const live = this.records()
      .map((r) => ({ r, p: all.find((p) => p.pid === r.pid) }))
      .filter((x) => x.p)
    need(live.length > 0, `no live daemon: ${j(this.records())}`)
    const { r, p } = live.at(-1)
    return {
      pid: p.pid,
      kind: /orca-runtime-[a-f0-9]+\.exe$|orca-runtime\.exe$/i.test(p.exe)
        ? 'bun'
        : /(Orca|orca-terminal-daemon)\.exe$/i.test(p.exe) && /daemon-entry/.test(p.cmd)
          ? 'node'
          : `? ${p.exe}`,
      exe: p.exe,
      version: r.appVersion,
      protocol: r.file,
      live: live.length,
      readyMs: Math.round(r.at - p.born)
    }
  }
  hosts(all = procs()) {
    const key = this.ud.toLowerCase()
    return all.filter(
      (p) => /orca-terminal-host/i.test(p.name) && (p.cmd ?? '').toLowerCase().includes(key)
    )
  }
  /** The daemon, its terminal host and every shell, also when the host was started detached. */
  family(all = procs()) {
    return [
      ...new Set(
        [this.daemon(all).pid, ...this.hosts(all).map((p) => p.pid)].flatMap((pid) =>
          tree(all, pid)
        )
      )
    ]
  }
  async create(shell, ms = 60000) {
    const t0 = Date.now()
    const { terminal } = await this.rpc(
      'terminal.create',
      { worktree: `id:${this.wt}`, ...(shell ? { shell } : {}) },
      ms
    )
    const t = new Term(this, terminal.handle, shell ?? 'powershell.exe')
    await until(`${shell} prompt`, async () => PROMPT[t.shell].test(await t.text()), ms, 50)
    t.promptMs = Date.now() - t0
    t.keep = `k${Math.floor(Math.random() * 1e9)}`
    await t.send(KEEP[t.shell](t.keep))
    await t.answers()
    return t
  }
  /** Handles may change across a restart, so each shell is found by the value only it holds. */
  async find(old, ms = 60000) {
    return until(
      `shell ${old.keep}`,
      async () => {
        const all = (await this.rpc('terminal.list', {})).terminals
        const n = Math.floor(Math.random() * 1e6)
        await Promise.all(
          all.map((x) =>
            this.rpc('terminal.send', {
              terminal: x.handle,
              text: MARK[old.shell](n),
              enter: true
            }).catch(() => {})
          )
        )
        await sleep(900)
        for (const x of all) {
          const t = new Term(this, x.handle, old.shell)
          if ((await t.text().catch(() => '')).includes(`M42${n}x${old.keep}`)) {
            t.keep = old.keep
            return t
          }
        }
      },
      ms
    )
  }
  destroy() {
    const all = procs(),
      key = this.ud.toLowerCase()
    const mine = all.filter((p) => (p.cmd ?? '').toLowerCase().includes(key)).map((p) => p.pid)
    for (const pid of [this.main, ...mine].filter(Boolean)) {
      kill(pid, true)
    }
  }
}
const PROMPT = {
  'powershell.exe': /PS [A-Z]:.*>/,
  'cmd.exe': /[A-Z]:\\[^>\n]*>/,
  'git-bash': /\$\s*("|$)/m,
  'wsl.exe': /[$#]\s*("|$)/m
}
const KEEP = {
  'powershell.exe': (k) => `$env:KEEP='${k}'`,
  'cmd.exe': (k) => `set KEEP=${k}`,
  'git-bash': (k) => `export KEEP=${k}`,
  'wsl.exe': (k) => `export KEEP=${k}`
}
// The typed line never contains the answer, so an echo alone cannot pass.
export const MARK = {
  'powershell.exe': (n) => `"M$(40+2)${n}x$env:KEEP"`,
  'cmd.exe': (n) => `echo M^42${n}x%KEEP%`,
  'git-bash': (n) => `echo "M$((40+2))${n}x$KEEP"`,
  'wsl.exe': (n) => `echo "M$((40+2))${n}x$KEEP"`
}
export class Term {
  constructor(orca, handle, shell) {
    Object.assign(this, { orca, handle, shell })
  }
  async text() {
    return (await this.orca.rpc('terminal.read', { terminal: this.handle })).terminal.tail.join(
      '\n'
    )
  }
  send(text, enter = true) {
    return this.orca.rpc('terminal.send', { terminal: this.handle, text, enter })
  }
  async answers(ms = 30000) {
    const n = Math.floor(Math.random() * 1e6),
      t = Date.now()
    await this.send(MARK[this.shell](n))
    await until(
      `answer from ${this.shell}`,
      async () => (await this.text()).includes(`M42${n}x${this.keep}`),
      ms,
      60
    )
    return Date.now() - t
  }
  close() {
    return this.orca.rpc('terminal.close', { terminal: this.handle })
  }
}
export const watcher = async (name) => {
  const out = join(LAB, `${name}-windows.jsonl`),
    stop = `${out}.stop`
  const c = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      join(import.meta.dirname, 'watch.ps1'),
      '-Out',
      out,
      '-Stop',
      stop
    ],
    {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe']
    }
  )
  let err = ''
  c.stderr.on('data', (d) => (err += d))
  const read = () =>
    fs
      .readFileSync(out, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l))
  await until('window watcher', () => read()[0]?.ready, 60000).catch((e) => {
    throw new Error(`${e.message} ${err.slice(0, 800)}`)
  })
  // Without these three the log proves nothing.
  const from = read().length
  for (let i = 0; i < 3; i++) {
    ps(`Start-Process cmd.exe -ArgumentList '/c','exit' -Wait`)
    await sleep(700)
  }
  const seen = read().slice(from)
  await check('window watcher catches three deliberate flashes', () => {
    need(seen.length >= 3, j(seen))
    return { caught: seen.length, first: seen[0] }
  })
  const start = read().length
  return {
    events: () => read().slice(start),
    end: () => fs.writeFileSync(stop, '')
  }
}
export const quantile = (a, q) => {
  const s = a.toSorted((x, y) => x - y)
  return s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)]
}
export const stat = (a) => ({
  n: a.length,
  p50: quantile(a, 0.5),
  p95: quantile(a, 0.95),
  min: Math.min(...a),
  max: Math.max(...a)
})
