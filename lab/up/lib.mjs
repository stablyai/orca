// LAB ONLY, disposable CI machine. From lab/win/lib.mjs of nwparker/scratch-adhoc-release, for all three systems.
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import { createConnection } from 'node:net'
import { join, delimiter } from 'node:path'
import { _electron as electron } from 'playwright'
import { startTrace } from './trace.mjs'
if (!process.env.GITHUB_ACTIONS) {
  process.exit(9)
}
export const WIN = process.platform === 'win32',
  MAC = process.platform === 'darwin'
export const LAB = process.env.LAB,
  HERE = import.meta.dirname
export const APP = WIN
  ? join(process.env.LOCALAPPDATA, 'Programs', 'Orca')
  : MAC
    ? '/Applications/Orca.app'
    : '/opt/Orca'
export const EXE = WIN
  ? join(APP, 'Orca.exe')
  : MAC
    ? join(APP, 'Contents/MacOS/Orca')
    : join(APP, 'orca-ide')
const T0 = Date.now()
export const say = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(1).padStart(7), ...a)
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export const j = (v, n = 1500) => (JSON.stringify(v) ?? '').slice(0, n)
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
export const sh = (c, a, o = {}) =>
  spawnSync(c, a, {
    encoding: 'utf8',
    timeout: 420000,
    windowsHide: true,
    maxBuffer: 1 << 28,
    ...o
  })
const list = (t) => (t ? [JSON.parse(t)].flat() : [])
export const procs = () =>
  WIN
    ? list(
        sh('powershell.exe', [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `Get-CimInstance Win32_Process | select @{n='pid';e={$_.ProcessId}},@{n='ppid';e={$_.ParentProcessId}},@{n='exe';e={$_.ExecutablePath}},@{n='cmd';e={$_.CommandLine}} | ConvertTo-Json -Compress`
        ]).stdout.trim()
      )
    : sh('/bin/ps', ['axww', '-o', 'pid=,ppid=,args='])
        .stdout.split('\n')
        .filter(Boolean)
        .map((l) => {
          const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)
          return { pid: +m[1], ppid: +m[2], cmd: m[3], exe: m[3].split(/ (?=[-/])/)[0] }
        })
export const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e.code === 'EPERM'
  }
}
/** The launchd job whose process this is; no label means that something else started it. */
export const launchdJob = (pid) => {
  const row = sh('/bin/launchctl', ['list'])
    .stdout.split('\n')
    .map((l) => l.split('\t'))
    .find((c) => +c[0] === pid && c[2]?.startsWith('com.stablyai.orca.terminal.'))
  const p = procs().find((x) => x.pid === pid)
  return { label: row?.[2] ?? null, ppid: p?.ppid, cmd: p?.cmd.slice(0, 300) }
}
export const kill = (pid) => {
  if (!Number.isInteger(pid) || pid < 100) {
    return
  }
  if (WIN) {
    sh('taskkill', ['/F', '/PID', String(pid)])
    return
  }
  try {
    process.kill(pid, 'SIGKILL')
  } catch {}
}
/** Puts one version in place the way a user's update does; the app is closed, the terminal service is not. */
export const install = (v) => {
  const t = Date.now()
  let r
  if (WIN && fs.existsSync(join(LAB, 'dl', v, 'app'))) {
    // An unpacked build has no installer; robocopy reports success as 0 to 7.
    r = sh('robocopy', [
      join(LAB, 'dl', v, 'app'),
      APP,
      '/MIR',
      '/NFL',
      '/NDL',
      '/NJH',
      '/R:5',
      '/W:1'
    ])
    r = { status: r.status < 8 ? 0 : r.status, stderr: r.stdout }
  } else if (WIN) {
    r = sh(join(LAB, 'dl', v, 'orca-windows-setup.exe'), ['/S'])
  } else if (MAC) {
    fs.rmSync(APP, { recursive: true, force: true })
    // Unpacked beforehand, as the updater does; putting it in place is then quick.
    r = sh('/bin/cp', ['-Rc', join(LAB, 'dl', v, 'Orca.app'), '/Applications/'])
  } else {
    r = sh('sudo', ['rsync', '-a', '--delete', `/pkg/${v}/`, '/opt/Orca/'])
  }
  need(r.status === 0, `install ${v}: ${r.status} ${r.stderr}`)
  return { v, seconds: Math.round((Date.now() - t) / 1000) }
}
export const newProfile = (name) => {
  const ud = join(LAB, 'p', name)
  fs.mkdirSync(join(ud, 'home'), { recursive: true })
  fs.mkdirSync(join(ud, 'proj'), { recursive: true })
  fs.mkdirSync(join(ud, 'run'), { recursive: true, mode: 0o700 })
  fs.mkdirSync(join(ud, 'bin'))
  fs.mkdirSync(join(ud, 'x'))
  fs.writeFileSync(join(ud, 'proj', 'README.md'), 'made up\n')
  // The public policy of the day, so the terminal service is the one users get.
  for (const c of ['stable', 'next']) {
    fs.copyFileSync(
      join(HERE, 'policy-helpers.json'),
      join(ud, `bun-aot-staged-helpers-policy-${c}.json`)
    )
    fs.copyFileSync(join(HERE, 'policy-v2.json'), join(ud, `bun-aot-policy-v2-${c}.json`))
    if (process.env.SIGNED) {
      // Newer than any published one, so the live policy doesn't change the service in the middle.
      for (const f of ['staged-helpers-policy', 'policy-v2']) {
        const p = join(ud, `bun-aot-${f}-${c}.json`)
        fs.writeFileSync(p, JSON.stringify({ ...JSON.parse(fs.readFileSync(p)), revision: 1000 }))
      }
    }
  }
  const stub = join(HERE, 'claude-stub.cjs'),
    log = join(ud, 'x', 'stub.jsonl')
  if (WIN) {
    fs.writeFileSync(
      join(ud, 'bin', 'claude.cmd'),
      `@echo off\r\n"${process.execPath}" "${stub}" "${log}" %*\r\n`
    )
  } else {
    fs.writeFileSync(
      join(ud, 'bin', 'claude'),
      `#!/bin/sh\nexec "${process.execPath}" "${stub}" "${log}" "$@"\n`,
      { mode: 0o755 }
    )
  }
  if (!WIN) {
    for (const f of ['.bashrc', '.zshrc']) {
      fs.writeFileSync(join(ud, 'home', f), `PS1='$ '\nexport PATH="${join(ud, 'bin')}:$PATH"\n`)
    }
    fs.writeFileSync(join(ud, 'home', '.bash_profile'), '. ~/.bashrc\n')
  }
  fs.writeFileSync(
    join(ud, 'orca-data.json'),
    JSON.stringify({
      settings: {
        defaultTuiAgent: 'blank',
        uiLanguage: 'en',
        terminalGpuAcceleration: 'off',
        sidebarSectionsIntro: 'dismissed',
        aiVaultSearch: { enabled: true },
        // The app's own setting against a download by itself in the middle of a session.
        ...((process.env.SIGNED || process.env.RELEASES) && {
          automaticUpdateMode: 'notify',
          automaticUpdates: false
        }),
        // As for people already on the compiled programs; else a stable to hourly switch starts one round without them.
        bunAotRolloutEnrolledChannels: { stable: true, next: true },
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
const KEEPENV = WIN
  ? /^(SystemRoot|SystemDrive|windir|ComSpec|PATHEXT|TEMP|TMP|LOCALAPPDATA|APPDATA|ProgramData|ProgramFiles.*|CommonProgram.*|NUMBER_OF_PROCESSORS|PROCESSOR_.*|OS|USERNAME|USERDOMAIN|COMPUTERNAME|PUBLIC|ALLUSERSPROFILE|PSModulePath)$/i
  : /^(DISPLAY|USER|LOGNAME|DBUS_SESSION_BUS_ADDRESS)$/
export class Orca {
  constructor(ud) {
    this.ud = ud
    this.log = ''
    this.proj = join(ud, 'proj')
    this.x = join(ud, 'x')
  }
  async open() {
    const home = fs.realpathSync.native(join(this.ud, 'home'))
    const sys = WIN
      ? (process.env.Path ?? process.env.PATH)
      : '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'
    const env = {
      ...Object.fromEntries(Object.entries(process.env).filter(([k]) => KEEPENV.test(k))),
      PATH: join(this.ud, 'bin') + delimiter + sys,
      HOME: home,
      USERPROFILE: home,
      LANG: 'en_US.UTF-8',
      ORCA_E2E_USER_DATA_DIR: this.ud,
      ORCA_E2E_HOME_DIR: home,
      ORCA_TELEMETRY_DISABLED: '1',
      DO_NOT_TRACK: '1',
      ...this.extraEnv,
      ...(WIN
        ? {}
        : {
            SHELL: MAC ? '/bin/zsh' : '/bin/bash',
            TMPDIR: join(this.ud, 'run'),
            XDG_RUNTIME_DIR: join(this.ud, 'run')
          })
    }
    need(
      !Object.keys(env).some((k) => k === 'ORCA_USER_DATA' || k === 'ORCA_USER_DATA_PATH'),
      'environment is not clean'
    )
    this.env = env
    this.openedAt = Date.now()
    this.movedAt = null
    this.app = await electron.launch({
      executablePath: EXE,
      args: WIN
        ? []
        : MAC
          ? ['--password-store=basic', '--use-mock-keychain', '-ApplePersistenceIgnoreState', 'YES']
          : [
              '--ozone-platform=x11',
              '--disable-gpu',
              '--disable-dev-shm-usage',
              '--password-store=basic'
            ],
      timeout: 400000,
      env,
      cwd: home
    })
    // Before the app has a window or a connection to its service.
    await this.onLaunch?.(this.app)
    if (this.trace) {
      await startTrace(this.app)
    }
    for (const s of ['stdout', 'stderr']) {
      this.app.process()[s]?.on('data', (d) => {
        this.log += d
        if (String(d).includes('Live handover completed')) {
          this.movedAt = Date.now()
        }
      })
    }
    this.page = await this.app.firstWindow({ timeout: 400000 })
    this.windowAt = Date.now()
    this.page.setDefaultTimeout(MAC ? 60000 : 15000)
    this.main = await this.app.evaluate(() => process.pid)
    this.version = await this.app.evaluate(({ app }) => app.getVersion())
    await until(
      'runtime answers',
      async () => this.meta().pid === this.main && this.rpc('status.get'),
      300000
    )
    await this.rpc('repo.add', { path: this.proj, kind: 'folder' }).catch(() => {})
    this.wt = await until(
      'workspace',
      async () =>
        (await this.rpc('worktree.list', {})).worktrees.find((w) => j(w, 1e5).includes('proj'))?.id
    )
    this.readyMs = Date.now() - this.openedAt
    return this
  }
  /** The app's own quit; the terminal service must outlive it. */
  async quit() {
    const pid = this.main
    let forced = false
    const t = Date.now()
    this.app.evaluate(({ app }) => app.quit()).catch(() => {})
    await until('app exit', () => !alive(pid), 45000).catch(async () => {
      forced = true
      await this.shot('quit-stuck')
      kill(pid)
    })
    this.app.close().catch(() => {})
    await sleep(1000)
    return { forced, ms: Date.now() - t }
  }
  async shot(name) {
    await this.page
      .screenshot({ path: join(process.env.OUT, `${name}.png`), timeout: 8000 })
      .catch(() => {})
  }
  meta() {
    return JSON.parse(fs.readFileSync(join(this.ud, 'orca-runtime.json'), 'utf8'))
  }
  async rpc(method, params = null, ms = 30000) {
    const m = this.meta(),
      e = m.transports.find((t) => t.kind === 'named-pipe' || t.kind === 'unix')
    need(e, `transports ${j(m.transports)}`)
    // What the CLI adds to a call that changes something.
    const keyed = /^(orchestration\.|agent\.send)/.test(method)
      ? { orchestrationContractVersion: 1, orchestrationRequestId: randomUUID() }
      : {}
    const r = await new Promise((ok, no) => {
      const s = createConnection(e.endpoint)
      let b = ''
      const t = setTimeout(() => (s.destroy(), no(new Error(`timeout ${method}`))), ms)
      const end = (err, v) => (clearTimeout(t), s.destroy(), err ? no(err) : ok(v))
      s.on('connect', () =>
        s.write(
          `${JSON.stringify({ id: randomUUID(), authToken: m.authToken, method, params, ...keyed })}\n`
        )
      )
      s.on('error', end)
      s.on('close', () => end(new Error(`closed ${method}`)))
      s.setEncoding('utf8')
      s.on('data', (d) => {
        const l = (b + d).split('\n')
        b = l.pop()
        for (const x of l) {
          const v = JSON.parse(x)
          if (!v._keepalive) {
            return end(null, v)
          }
        }
      })
    })
    if (!r.ok) {
      throw new Error(`${method} ${j(r.error, 500)}`)
    }
    return r.result
  }
  /** What really runs the terminals: from the live process, not from settings. */
  daemons() {
    const d = join(this.ud, 'daemon'),
      all = procs()
    return (fs.existsSync(d) ? fs.readdirSync(d) : [])
      .filter((f) => /^daemon-v\d+\.pid$/.test(f))
      .map((f) => {
        try {
          return { file: f, ...JSON.parse(fs.readFileSync(join(d, f), 'utf8')) }
        } catch {
          return {}
        }
      })
      .map((r) => ({ r, p: all.find((p) => p.pid === r.pid) }))
      .filter((x) => x.p)
      .map(({ r, p }) => ({
        pid: p.pid,
        app: r.appVersion,
        file: r.file,
        startedAt: r.startedAtMs,
        kind: /orca-internal-child|orca-runtime/.test(p.cmd) ? 'bun' : 'node'
      }))
  }
  /** Processes of this profile or this app that the terminal service did not start. */
  leftover() {
    const all = procs(),
      kept = new Set(this.daemons().map((d) => d.pid))
    for (let more = true; more;) {
      more = false
      for (const p of all) {
        if (kept.has(p.ppid) && !kept.has(p.pid)) {
          kept.add(p.pid)
          more = true
        }
      }
    }
    const mine = [this.ud.toLowerCase(), APP.toLowerCase()]
    return all
      .filter((p) => !kept.has(p.pid) && p.pid !== process.pid)
      .filter((p) => mine.some((m) => `${p.exe ?? ''} ${p.cmd ?? ''}`.toLowerCase().includes(m)))
      .map((p) => ({ pid: p.pid, ppid: p.ppid, cmd: (p.cmd ?? p.exe).slice(0, 300) }))
  }
  destroy() {
    for (const p of procs().filter(
      (p) => (p.cmd ?? '').toLowerCase().includes(this.ud.toLowerCase()) || p.pid === this.main
    )) {
      kill(p.pid)
    }
    for (const n of ['a.pid', 'b.pid', 'paced.pid', 'flood.pid', 'heavy.pid']) {
      try {
        kill(+fs.readFileSync(join(this.x, n), 'utf8'))
      } catch {}
    }
  }
}
