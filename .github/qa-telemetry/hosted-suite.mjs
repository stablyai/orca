#!/usr/bin/env node
// Cross-platform desktop telemetry suite runner for Linux, macOS, and Windows.
// Uses a loopback-only TLS capture proxy, throwaway HOME/userData, stand-in agy on PATH,
// real private gnome-keyring on a private D-Bus session bus on Linux, and verifies packaged
// orca-terminal-host SHA-256 on live processes.

import { execFileSync, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const isWin = process.platform === 'win32'
const isMac = process.platform === 'darwin'
const isLinux = process.platform === 'linux'

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]
    if (k.startsWith('--')) {
      const name = k.slice(2)
      const val = argv[i + 1]
      if (val === undefined || val.startsWith('--')) out[name] = true
      else {
        out[name] = val
        i++
      }
    }
  }
  return out
}

const args = parseArgs(process.argv.slice(2))
const worktree = path.resolve(String(args.worktree || process.cwd()))
const scriptsDir = path.resolve(String(args['scripts-dir'] || path.dirname(fileURLToPath(import.meta.url))))
const outDir = path.resolve(String(args['out-dir'] || path.join(worktree, 'results')))
const agyBin = path.resolve(String(args['agy-bin']))
const hostBin = path.resolve(String(args['host-bin']))
const suite = String(args.suite || (isLinux ? 'linux-pr' : 'default'))
const electronBin = path.resolve(
  String(
    args['electron-bin'] ||
      (isMac
        ? path.join(worktree, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
        : isWin
          ? path.join(worktree, 'node_modules/electron/dist/electron.exe')
          : path.join(worktree, 'node_modules/electron/dist/electron'))
  )
)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const shQuote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`

function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port
      s.close(() => resolve(p))
    })
    s.on('error', reject)
  })
}

function initRunDir(runDir, optedIn) {
  fs.mkdirSync(path.join(runDir, 'home', '.gemini', 'antigravity-cli'), { recursive: true })
  fs.mkdirSync(path.join(runDir, 'home', '.config'), { recursive: true })
  fs.mkdirSync(path.join(runDir, 'home', '.local', 'share'), { recursive: true })
  fs.mkdirSync(path.join(runDir, 'home', '.local', 'state'), { recursive: true })
  fs.mkdirSync(path.join(runDir, 'home', '.cache'), { recursive: true })
  fs.mkdirSync(path.join(runDir, 'home', '.claude'), { recursive: true })
  fs.mkdirSync(path.join(runDir, 'home', '.codex'), { recursive: true })
  fs.mkdirSync(path.join(runDir, 'userData'), { recursive: true })
  fs.mkdirSync(path.join(runDir, 'workspaces'), { recursive: true })
  fs.mkdirSync(path.join(runDir, 'sample-project'), { recursive: true })
  fs.mkdirSync(path.join(runDir, 'bin'), { recursive: true })
  fs.mkdirSync(path.join(runDir, 'run', 'keyring'), { recursive: true })
  fs.mkdirSync(path.join(runDir, 'tmp'), { recursive: true })
  fs.mkdirSync(path.join(runDir, 'proxy'), { recursive: true })
  if (!isWin) {
    for (const p of [
      path.join(runDir, 'home'),
      path.join(runDir, 'run'),
      path.join(runDir, 'run', 'keyring'),
      path.join(runDir, 'userData')
    ]) {
      fs.chmodSync(p, 0o700)
    }
  }

  const repoDir = path.join(runDir, 'sample-project')
  if (!fs.existsSync(path.join(repoDir, '.git'))) {
    fs.writeFileSync(path.join(repoDir, 'README.md'), '# Sample Project\n\nSynthetic test workspace.\n')
    const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: isWin ? 'NUL' : '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
    execFileSync('git', ['-C', repoDir, 'init', '-q', '-b', 'main'], { env: gitEnv })
    execFileSync('git', ['-C', repoDir, 'config', 'user.name', 'Test User'], { env: gitEnv })
    execFileSync('git', ['-C', repoDir, 'config', 'user.email', 'user@example.invalid'], { env: gitEnv })
    execFileSync('git', ['-C', repoDir, 'add', 'README.md'], { env: gitEnv })
    execFileSync('git', ['-C', repoDir, 'commit', '-q', '-m', 'Initial commit'], { env: gitEnv })
  }

  const destAgy = path.join(runDir, 'bin', isWin ? 'agy.exe' : 'agy')
  fs.copyFileSync(agyBin, destAgy)
  if (!isWin) fs.chmodSync(destAgy, 0o755)

  const installId = crypto.randomUUID()
  const seed = {
    settings: {
      workspaceDir: path.join(runDir, 'workspaces'),
      agentStatusHooksEnabled: true,
      automaticAccountSwitching: true,
      nativeChatAutoContinueAfterUsageLimit: true,
      nativeChatAutoContinueAfterUsageLimitDefaultedOn: true,
      nativeChatInheritShellEnvironment: false,
      nativeChatProviders: { antigravity: true, claude: true, codex: true },
      telemetry: {
        optedIn: Boolean(optedIn),
        installId,
        existedBeforeTelemetryRelease: false
      }
    },
    onboarding: { flowVersion: 4, closedAt: 1, outcome: 'completed', lastCompletedStep: 5 },
    ui: { contextualToursAutoEligible: false, usagePercentageDisplayChangeNoticeDismissed: true }
  }
  const seedStr = JSON.stringify(seed, null, 2)
  fs.writeFileSync(path.join(runDir, 'userData', 'orca-data.json'), seedStr)
  fs.writeFileSync(path.join(runDir, 'userData', 'settings.json'), seedStr)
  return { installId }
}

async function startLinuxKeyring(runDir, phase) {
  const homeDir = path.join(runDir, 'home')
  const runtimeDir = path.join(runDir, 'run')
  const keyringDir = path.join(runtimeDir, 'keyring')
  const busSock = path.join(runtimeDir, `bus-${phase}`)
  const busAddr = `unix:path=${busSock}`
  const dbusConf = path.join(runDir, 'dbus.conf')
  fs.writeFileSync(
    dbusConf,
    '<busconfig><type>session</type><listen>unix:runtime=yes</listen><auth>EXTERNAL</auth><policy context="default"><allow send_destination="*"/><allow receive_sender="*"/><allow own="*"/></policy></busconfig>\n'
  )
  if (fs.existsSync(busSock)) fs.unlinkSync(busSock)

  const busEnv = {
    HOME: homeDir,
    XDG_CONFIG_HOME: path.join(homeDir, '.config'),
    XDG_DATA_HOME: path.join(homeDir, '.local', 'share'),
    XDG_STATE_HOME: path.join(homeDir, '.local', 'state'),
    XDG_CACHE_HOME: path.join(homeDir, '.cache'),
    XDG_RUNTIME_DIR: runtimeDir,
    PATH: '/usr/local/bin:/usr/bin:/bin'
  }
  const dbusLogFd = fs.openSync(path.join(runDir, `dbus-${phase}.log`), 'a')
  const dbusProc = spawn('dbus-daemon', ['--config-file=' + dbusConf, '--nofork', '--address=' + busAddr], {
    env: busEnv,
    stdio: ['ignore', dbusLogFd, dbusLogFd]
  })
  for (let i = 0; i < 50 && !fs.existsSync(busSock); i++) await sleep(100)
  if (!fs.existsSync(busSock)) throw new Error(`Private dbus-daemon socket missing at ${busSock}`)

  const krEnv = { ...busEnv, DBUS_SESSION_BUS_ADDRESS: busAddr }
  const krLogFd = fs.openSync(path.join(runDir, `keyring-${phase}.log`), 'a')
  const krProc = spawn(
    'gnome-keyring-daemon',
    ['--foreground', '--unlock', '--components=secrets', '--control-directory=' + keyringDir],
    { env: krEnv, stdio: ['pipe', krLogFd, krLogFd] }
  )
  krProc.stdin.write('\n')
  krProc.stdin.end()

  let busctlOut = ''
  for (let i = 0; i < 50; i++) {
    try {
      busctlOut = execFileSync('busctl', ['--user', 'status', 'org.freedesktop.secrets'], {
        env: krEnv,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      })
      break
    } catch {
      await sleep(100)
    }
  }
  if (!busctlOut) throw new Error('Private gnome-keyring-daemon did not claim org.freedesktop.secrets')
  execFileSync('secret-tool', ['store', '--label=check-probe', 'service', 'desktop-check', 'account', 'probe'], {
    env: krEnv,
    input: 'check-secret-roundtrip'
  })
  const got = execFileSync('secret-tool', ['lookup', 'service', 'desktop-check', 'account', 'probe'], {
    env: krEnv,
    encoding: 'utf8'
  }).trim()
  if (got !== 'check-secret-roundtrip') throw new Error(`secret-tool roundtrip mismatch: ${got}`)
  execFileSync('secret-tool', ['clear', 'service', 'desktop-check', 'account', 'probe'], { env: krEnv })

  fs.writeFileSync(
    path.join(runDir, `busctl-${phase}.txt`),
    `DBUS_SESSION_BUS_ADDRESS=${busAddr}\n${busctlOut}\nsecret-tool roundtrip: OK (KEYRING_PID=${krProc.pid})\n`
  )

  return {
    busAddr,
    stop: () => {
      for (const p of [krProc, dbusProc]) {
        try {
          if (p.exitCode === null) p.kill('SIGTERM')
        } catch {}
      }
      for (const fd of [krLogFd, dbusLogFd]) {
        try {
          fs.closeSync(fd)
        } catch {}
      }
    }
  }
}

async function startProxy(runDir, phase) {
  const readyFile = path.join(runDir, `proxy-ready-${phase}.json`)
  const logFile = path.join(runDir, 'telemetry-capture.jsonl')
  const stderrLog = fs.openSync(path.join(runDir, `proxy-${phase}.log`), 'a')
  if (fs.existsSync(readyFile)) fs.unlinkSync(readyFile)
  const proc = spawn(
    process.execPath,
    [
      path.join(scriptsDir, 'telemetry-capture-proxy.mjs'),
      '--dir',
      path.join(runDir, 'proxy'),
      '--log',
      logFile,
      '--ready-file',
      readyFile
    ],
    { stdio: ['ignore', stderrLog, stderrLog] }
  )
  fs.writeFileSync(path.join(runDir, 'proxy.pid'), String(proc.pid))
  for (let i = 0; i < 60 && !fs.existsSync(readyFile); i++) await sleep(100)
  if (!fs.existsSync(readyFile)) throw new Error(`Proxy failed to start for ${runDir}`)
  const info = JSON.parse(fs.readFileSync(readyFile, 'utf8'))
  return {
    proc,
    info,
    stop: () => {
      try {
        if (proc.exitCode === null) proc.kill('SIGTERM')
      } catch {}
      try {
        fs.closeSync(stderrLog)
      } catch {}
    }
  }
}

async function waitCdp(port, proc, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (proc && proc.exitCode !== null) {
      throw new Error(`Electron exited early with code ${proc.exitCode} before CDP on port ${port}`)
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`)
      if (res.ok) return await res.json()
    } catch {}
    await sleep(400)
  }
  throw new Error(`CDP did not become ready on port ${port}`)
}

async function gracefulCloseCdp(port, proc) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`)
    const info = await res.json()
    const ws = new WebSocket(info.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => {
      ws.onopen = resolve
      ws.onerror = reject
      setTimeout(() => reject(new Error('ws timeout')), 3000)
    })
    ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }))
    await sleep(800)
    ws.close()
  } catch {}
  for (let i = 0; i < 40; i++) {
    if (proc.exitCode !== null) return
    await sleep(250)
  }
  try {
    proc.kill('SIGTERM')
  } catch {}
  await sleep(1000)
  if (proc.exitCode === null) {
    try {
      proc.kill('SIGKILL')
    } catch {}
  }
}

function captureLiveTerminalHostProof(expectedSha) {
  const lines = [`expected_host_sha256=${expectedSha}`]
  try {
    if (isWin) {
      const out = execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          "Get-CimInstance Win32_Process -Filter \"Name='orca-terminal-host.exe'\" | Select-Object ProcessId,ExecutablePath | ConvertTo-Json -Compress"
        ],
        { encoding: 'utf8', timeout: 8000 }
      ).trim()
      if (out) {
        const parsed = JSON.parse(out)
        const arr = Array.isArray(parsed) ? parsed : [parsed]
        for (const item of arr) {
          if (item?.ExecutablePath && fs.existsSync(item.ExecutablePath)) {
            lines.push(
              `live_pid=${item.ProcessId} exe=${item.ExecutablePath} sha256=${sha256File(item.ExecutablePath)}`
            )
          }
        }
      }
    } else if (isLinux) {
      const out = execFileSync('pgrep', ['-f', 'orca-terminal-host'], { encoding: 'utf8', timeout: 5000 }).trim()
      for (const pid of out.split('\n').map((s) => s.trim()).filter(Boolean)) {
        try {
          const exe = fs.readlinkSync(`/proc/${pid}/exe`)
          if (exe.includes('orca-terminal-host') && fs.existsSync(exe)) {
            lines.push(`live_pid=${pid} exe=${exe} sha256=${sha256File(exe)}`)
          }
        } catch {}
      }
    } else if (isMac) {
      const out = execFileSync('pgrep', ['-fl', 'orca-terminal-host'], { encoding: 'utf8', timeout: 5000 }).trim()
      for (const line of out.split('\n').filter(Boolean)) {
        const [pid] = line.trim().split(/\s+/)
        const exe = line.slice(pid.length).trim().split(/\s+/)[0]
        const sha = exe && fs.existsSync(exe) ? sha256File(exe) : 'unknown'
        lines.push(`live_pid=${pid} exe=${exe} sha256=${sha}`)
      }
    }
  } catch {}
  return lines.join('\n') + '\n'
}

async function launchOrcaInstance({ runDir, phase, cdpPort, proxyInfo, busAddr, forceDnt = false }) {
  const appLogFd = fs.openSync(path.join(runDir, `app-${phase}.log`), 'a')
  const baseEnv = { ...process.env }
  for (const k of [
    'CI',
    'GITHUB_ACTIONS',
    'GITLAB_CI',
    'CIRCLECI',
    'TRAVIS',
    'BUILDKITE',
    'JENKINS_URL',
    'TEAMCITY_VERSION',
    'DO_NOT_TRACK',
    'ORCA_TELEMETRY_DISABLED'
  ]) {
    delete baseEnv[k]
  }
  const homeDir = path.join(runDir, 'home')
  const userDataDir = path.join(runDir, 'userData')
  const pathSep = isWin ? ';' : ':'
  const launchEnv = {
    ...baseEnv,
    ...(forceDnt ? { DO_NOT_TRACK: '1', ORCA_TELEMETRY_DISABLED: '1' } : {}),
    HOME: homeDir,
    USERPROFILE: homeDir,
    XDG_CONFIG_HOME: path.join(homeDir, '.config'),
    XDG_DATA_HOME: path.join(homeDir, '.local', 'share'),
    XDG_STATE_HOME: path.join(homeDir, '.local', 'state'),
    XDG_CACHE_HOME: path.join(homeDir, '.cache'),
    ...(isLinux
      ? {
          XDG_RUNTIME_DIR: path.join(runDir, 'run'),
          DBUS_SESSION_BUS_ADDRESS: busAddr,
          DISPLAY: process.env.DISPLAY || ':99',
          XDG_SESSION_TYPE: 'x11',
          TMPDIR: path.join(runDir, 'tmp'),
          BROWSER: '/usr/bin/false'
        }
      : isWin
        ? {
            APPDATA: path.join(homeDir, 'AppData', 'Roaming'),
            LOCALAPPDATA: path.join(homeDir, 'AppData', 'Local'),
            TEMP: path.join(runDir, 'tmp'),
            TMP: path.join(runDir, 'tmp'),
            ...(process.env.PSModuleAnalysisCachePath
              ? { PSModuleAnalysisCachePath: process.env.PSModuleAnalysisCachePath }
              : {})
          }
        : { TMPDIR: path.join(runDir, 'tmp') }),
    ORCA_BACKGROUND_LAUNCH: '1',
    ORCA_DISABLE_MACOS_LOGIN_SHELL: '1',
    ORCA_E2E_USER_DATA_DIR: userDataDir,
    ORCA_E2E_HOME_DIR: homeDir,
    AGY_UNIFIED_LOGIN: '0',
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
    AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
    QA_AGY_RUN_DIR: runDir,
    QA_AGY_LOG: path.join(runDir, 'agy-events.jsonl'),
    QA_AGY_SCENARIO: path.join(runDir, 'agy-scenario.json'),
    HTTPS_PROXY: `http://127.0.0.1:${proxyInfo.port}`,
    HTTP_PROXY: `http://127.0.0.1:${proxyInfo.port}`,
    NO_PROXY: 'localhost,127.0.0.1',
    NODE_USE_ENV_PROXY: '1',
    PATH: `${path.join(runDir, 'bin')}${pathSep}${path.dirname(process.execPath)}${pathSep}${baseEnv.PATH || ''}`
  }
  if (isWin) {
    fs.mkdirSync(launchEnv.APPDATA, { recursive: true })
    fs.mkdirSync(launchEnv.LOCALAPPDATA, { recursive: true })
  }

  const electronFlags = [
    worktree,
    '--no-sandbox',
    '--disable-gpu',
    ...(isLinux ? ['--disable-dev-shm-usage', '--ozone-platform=x11', '--password-store=gnome-libsecret'] : []),
    `--user-data-dir=${userDataDir}`,
    `--remote-debugging-port=${cdpPort}`,
    '--remote-debugging-address=127.0.0.1',
    `--proxy-server=http://127.0.0.1:${proxyInfo.port}`,
    '--proxy-bypass-list=localhost,127.0.0.1',
    `--ignore-certificate-errors-spki-list=${proxyInfo.spki}`,
    '--disable-http2',
    '--disable-background-networking',
    '--host-resolver-rules=MAP us.i.posthog.com 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
    ...(isMac ? ['--use-mock-keychain'] : [])
  ]

  const blockGroup = isMac
    ? process.env.QA_MAC_BLOCK_GROUP
    : isLinux
      ? process.env.QA_LINUX_BLOCK_GROUP
      : null

  let proc
  if (blockGroup) {
    const launchSh = path.join(runDir, `launch-${phase}.sh`)
    const envLines = Object.entries(launchEnv)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `export ${k}=${shQuote(v)}`)
    const cmdLine = [electronBin, ...electronFlags].map(shQuote).join(' ')
    fs.writeFileSync(
      launchSh,
      `#!/usr/bin/env bash\nset -euo pipefail\n${envLines.join('\n')}\ncd ${shQuote(worktree)}\nexec ${cmdLine}\n`,
      { mode: 0o755 }
    )
    if (isLinux) {
      const uid = String(process.getuid())
      proc = spawn('sudo', ['setpriv', `--reuid=${uid}`, `--regid=${blockGroup}`, '--clear-groups', '/bin/bash', launchSh], {
        cwd: worktree,
        stdio: ['ignore', appLogFd, appLogFd]
      })
    } else {
      proc = spawn('sudo', ['-u', os.userInfo().username, '-g', blockGroup, '/bin/bash', launchSh], {
        cwd: worktree,
        stdio: ['ignore', appLogFd, appLogFd]
      })
    }
  } else {
    proc = spawn(electronBin, electronFlags, {
      cwd: worktree,
      env: launchEnv,
      stdio: ['ignore', appLogFd, appLogFd]
    })
  }

  return {
    proc,
    closeLog: () => {
      try {
        fs.closeSync(appLogFd)
      } catch {}
    }
  }
}

async function runPhase({
  runDir,
  mode,
  phase,
  optedIn,
  savedCount = 3,
  switching = 'on',
  reuseDir = false,
  keepBin = false,
  forceDnt = false,
  paired = false
}) {
  if (!reuseDir) {
    initRunDir(runDir, optedIn)
    if (paired) {
      initRunDir(path.join(runDir, 'viewer'), true)
    }
  }
  const cdpPort = await freePort()
  const keyring = isLinux ? await startLinuxKeyring(runDir, phase) : null
  const proxy = await startProxy(runDir, phase)
  const appInst = await launchOrcaInstance({
    runDir,
    phase,
    cdpPort,
    proxyInfo: proxy.info,
    busAddr: keyring?.busAddr,
    forceDnt
  })

  let viewerCdpPort = null
  let viewerKeyring = null
  let viewerProxy = null
  let viewerInst = null
  const viewerDir = path.join(runDir, 'viewer')

  const expectedHostSha = sha256File(hostBin)
  let result = null
  try {
    await waitCdp(cdpPort, appInst.proc, 75_000)

    if (paired) {
      viewerCdpPort = await freePort()
      viewerKeyring = isLinux ? await startLinuxKeyring(viewerDir, 'viewer') : null
      viewerProxy = await startProxy(viewerDir, 'viewer')
      viewerInst = await launchOrcaInstance({
        runDir: viewerDir,
        phase: 'viewer',
        cdpPort: viewerCdpPort,
        proxyInfo: viewerProxy.info,
        busAddr: viewerKeyring?.busAddr,
        forceDnt: false
      })
      await waitCdp(viewerCdpPort, viewerInst.proc, 75_000)
    }

    const driverOut = path.join(runDir, `${mode}-result.json`)
    const driverArgs = [
      path.join(scriptsDir, 'qa-driver.mjs'),
      '--mode',
      mode,
      '--run-dir',
      runDir,
      '--cdp-port',
      String(cdpPort),
      '--capture-log',
      path.join(runDir, 'telemetry-capture.jsonl'),
      '--saved-count',
      String(savedCount),
      '--switching',
      switching,
      '--proxy-port',
      String(proxy.info.port),
      '--proxy-pid-file',
      path.join(runDir, 'proxy.pid'),
      '--out',
      driverOut,
      ...(paired
        ? [
            '--viewer-cdp-port',
            String(viewerCdpPort),
            '--viewer-capture-log',
            path.join(viewerDir, 'telemetry-capture.jsonl')
          ]
        : [])
    ]
    execFileSync(process.execPath, driverArgs, {
      cwd: worktree,
      env: { ...process.env, QA_WORKTREE: worktree },
      stdio: 'inherit',
      timeout: 180_000
    })
    fs.writeFileSync(
      path.join(runDir, `terminal-host-proof-${phase}.txt`),
      captureLiveTerminalHostProof(expectedHostSha)
    )
    result = JSON.parse(fs.readFileSync(driverOut, 'utf8'))
  } finally {
    if (viewerInst) {
      await gracefulCloseCdp(viewerCdpPort, viewerInst.proc)
      viewerInst.closeLog()
    }
    viewerProxy?.stop()
    viewerKeyring?.stop()

    await gracefulCloseCdp(cdpPort, appInst.proc)
    appInst.closeLog()
    proxy.stop()
    keyring?.stop()

    if (!keepBin) {
      for (const dirToTrim of paired ? [runDir, viewerDir] : [runDir]) {
        const binFile = path.join(dirToTrim, 'bin', isWin ? 'agy.exe' : 'agy')
        try {
          if (fs.existsSync(binFile)) fs.unlinkSync(binFile)
        } catch {}
      }
    }
    await sleep(600)
  }
  return result
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true })
  const summaryPath = path.join(outDir, `summary-${suite}.json`)
  const summary = {
    platform: process.platform,
    arch: process.arch,
    suite,
    hostBin,
    hostSha256: sha256File(hostBin),
    cases: {}
  }

  const runCase = async (name, fn) => {
    console.log(`\n=== Running ${name} ===`)
    try {
      const r = await fn()
      summary.cases[name] = r
      console.log(`=== ${name}: pass=${r?.pass} ===`)
    } catch (e) {
      console.error(`=== ${name} ERROR: ${e?.message || e} ===`)
      summary.cases[name] = { pass: false, error: String(e?.stack || e) }
    }
    fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 2))
    if (suite === 'default' || suite === 'linux-pr') {
      fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2))
    }
  }

  if (suite === 'linux-main') {
    await runCase('case1-main-chat', () =>
      runPhase({
        runDir: path.join(outDir, 'case1-main-chat'),
        mode: 'case1-main-chat',
        phase: 'single',
        optedIn: false,
        forceDnt: true
      })
    )
    await runCase('case1b-main-403-then-tos', () =>
      runPhase({
        runDir: path.join(outDir, 'case1b-main-403-then-tos'),
        mode: 'case1b-main-403-then-tos',
        phase: 'single',
        optedIn: false,
        forceDnt: true
      })
    )
    await runCase('case9-main-healthy', () =>
      runPhase({
        runDir: path.join(outDir, 'case9-main-healthy'),
        mode: 'case9-healthy',
        phase: 'single',
        optedIn: false,
        forceDnt: true
      })
    )
  } else {
    await runCase('case1-chat', () =>
      runPhase({ runDir: path.join(outDir, 'case1-chat'), mode: 'case1-chat', phase: 'single', optedIn: true })
    )
    await runCase('case1b-403-then-tos', () =>
      runPhase({
        runDir: path.join(outDir, 'case1b-403-then-tos'),
        mode: 'case1b-403-then-tos',
        phase: 'single',
        optedIn: true
      })
    )
    await runCase('case2-terminal', () =>
      runPhase({ runDir: path.join(outDir, 'case2-terminal'), mode: 'case2-terminal', phase: 'single', optedIn: true })
    )
    await runCase('case3-dedup', async () => {
      const dir = path.join(outDir, 'case3-dedup')
      const b1 = await runPhase({
        runDir: dir,
        mode: 'case3-boot1',
        phase: 'boot1',
        optedIn: true,
        reuseDir: false,
        keepBin: true
      })
      const b2 = await runPhase({
        runDir: dir,
        mode: 'case3-boot2',
        phase: 'boot2',
        optedIn: true,
        reuseDir: true,
        keepBin: false
      })
      return { pass: Boolean(b1?.pass && b2?.pass), boot1: b1, boot2: b2 }
    })
    await runCase('case4-0-off', () =>
      runPhase({
        runDir: path.join(outDir, 'case4-0-off'),
        mode: 'case4-values',
        phase: 'single',
        optedIn: true,
        savedCount: 0,
        switching: 'off'
      })
    )
    await runCase('case4-1-on', () =>
      runPhase({
        runDir: path.join(outDir, 'case4-1-on'),
        mode: 'case4-values',
        phase: 'single',
        optedIn: true,
        savedCount: 1,
        switching: 'on'
      })
    )
    await runCase('case4-2-on-agy-off', () =>
      runPhase({
        runDir: path.join(outDir, 'case4-2-on-agy-off'),
        mode: 'case4-values',
        phase: 'single',
        optedIn: true,
        savedCount: 2,
        switching: 'on-agy-off'
      })
    )
    await runCase('case4-2-on', () =>
      runPhase({
        runDir: path.join(outDir, 'case4-2-on'),
        mode: 'case4-values',
        phase: 'single',
        optedIn: true,
        savedCount: 2,
        switching: 'on'
      })
    )
    await runCase('case5-negatives', () =>
      runPhase({ runDir: path.join(outDir, 'case5-negatives'), mode: 'case5-negatives', phase: 'single', optedIn: true })
    )
    await runCase('case6-sharing-off', () =>
      runPhase({
        runDir: path.join(outDir, 'case6-sharing-off'),
        mode: 'case6-sharing-off',
        phase: 'single',
        optedIn: false
      })
    )
    if (suite === 'linux-pr') {
      await runCase('case8-paired', () =>
        runPhase({
          runDir: path.join(outDir, 'case8-paired'),
          mode: 'case8-paired',
          phase: 'paired',
          optedIn: true,
          paired: true
        })
      )
      await runCase('case9-pr-healthy', () =>
        runPhase({
          runDir: path.join(outDir, 'case9-pr-healthy'),
          mode: 'case9-healthy',
          phase: 'single',
          optedIn: false,
          forceDnt: true
        })
      )
    }
    await runCase('forced-failure', () =>
      runPhase({
        runDir: path.join(outDir, 'forced-failure'),
        mode: 'forced-failure',
        phase: 'single',
        optedIn: true
      })
    )
  }

  fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 2))
  if (suite === 'default' || suite === 'linux-pr') {
    fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2))
  }
  const total = Object.keys(summary.cases).length
  const passed = Object.values(summary.cases).filter((c) => c?.pass).length
  console.log(`\nDONE (${suite}): ${passed}/${total} passed`)
  process.exit(0)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
