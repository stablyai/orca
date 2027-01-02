// Hosted Windows Antigravity QA driver for PR #99619 repeat run (CredWriteW Win32 error 8 refusal).
// Runs preflight isolation + empty Credential Manager proof, then Case a+b, Case c (30s reset), Case d (normal chat).
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'

const version = process.argv[2] // 'main' | 'pr'
if (version !== 'main' && version !== 'pr') throw new Error('usage: node agy-run.mjs <main|pr>')

const checkDir = import.meta.dirname
const workspace = process.env.GITHUB_WORKSPACE || process.cwd()
const runnerTemp = process.env.RUNNER_TEMP || path.dirname(checkDir)
const agyBin = path.join(runnerTemp, 'agy-bin')
const outDir = process.env.OUT_DIR || path.join(runnerTemp, 'results')
const expectedSha = process.env.EXPECTED_SHA || ''
const J = JSON.stringify
const T00 = Date.now()
fs.mkdirSync(outDir, { recursive: true })

const credExe = path.join(agyBin, 'cred.exe')
const agyExe = path.join(agyBin, 'agy.exe')
const electronExe = path.join(workspace, 'node_modules', 'electron', 'dist', 'electron.exe')
const OTHER_AGENTS =
  'acli aider amp ante auggie autohand cbc claude cline cn codebuddy codebuff codex command-code copilot crush cursor cursor-agent devin droid dsh dsh-tui freebuff gemini gh glab goose grok hermes jcode kilo kimi kimi-code kiro-cli mcode mimo minimax-code mistral-vibe muse omp openclaude openclaw opencode opencode2 openhands pi prime-agent qoder qodercli qodercn qoderclicn qwen reasonix rovodev traecli vibe vibe-acp zcode zcode-cli'.split(
    ' '
  )

function makeCredential(sub, email, gen) {
  const claims = { iss: 'https://accounts.google.com', sub, email, email_verified: true, iat: gen }
  return J({
    auth_method: 'consumer',
    id_token: `e30.${Buffer.from(J(claims)).toString('base64url')}.synthetic`,
    token: {
      access_token: `synthetic-${sub}-${gen}`,
      refresh_token: `refresh-${sub}-${gen}`,
      expiry: `2030-01-01T00:00:${String(gen).padStart(2, '0')}Z`
    }
  })
}

const CRED_A = makeCredential('sub-a', 'ada@example.test', 1)
const CRED_B = makeCredential('sub-b', 'ben@example.test', 2)
const TARGET_LEGACY = 'gemini:antigravity'
const TARGET_UNIFIED = 'gemini:antigravity-unified'

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16)
const clean = (s) =>
  String(s)
    .replaceAll(runnerTemp, '<temp>')
    .replaceAll(workspace, '<repo>')
    .replace(/[A-Za-z]:\\Users\\[^\\\s"]+/gi, '<user>')

const runLogPath = path.join(outDir, `agy-${version}.jsonl`)
fs.writeFileSync(runLogPath, '')
function log(obj) {
  const line = clean(J({ at: Date.now() - T00, ver: version, ...obj }))
  console.log(line.slice(0, 1200))
  fs.appendFileSync(runLogPath, line + '\n')
}

function credList() {
  const r = spawnSync(credExe, ['list'], { encoding: 'utf8', windowsHide: true, timeout: 10000 })
  if (r.status !== 0) throw new Error(`cred list failed: ${r.status} ${r.stderr}`)
  return r.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
}
function credRead(target = TARGET_LEGACY) {
  const r = spawnSync(credExe, ['read', target], { encoding: 'utf8', windowsHide: true, timeout: 10000 })
  if (r.status === 2) return null
  if (r.status !== 0) throw new Error(`cred read ${target} failed: ${r.status} ${r.stderr}`)
  return r.stdout
}
function credWrite(contents, target = TARGET_LEGACY, user = 'antigravity') {
  const tmp = path.join(runnerTemp, `cred-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`)
  fs.writeFileSync(tmp, contents, 'utf8')
  try {
    const r = spawnSync(credExe, ['write', target, user, tmp], { encoding: 'utf8', windowsHide: true, timeout: 10000 })
    if (r.status !== 0) throw new Error(`cred write ${target} failed: ${r.status} ${r.stderr}`)
  } finally {
    try {
      fs.unlinkSync(tmp)
    } catch {}
  }
}
function credDelete(target = TARGET_LEGACY) {
  const r = spawnSync(credExe, ['delete', target], { encoding: 'utf8', windowsHide: true, timeout: 10000 })
  if (r.status !== 0) throw new Error(`cred delete ${target} failed: ${r.status} ${r.stderr}`)
}

async function until(fn, ms = 30000, every = 120, what = 'condition') {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) throw new Error(`deadline waiting for ${what}`)
    await sleep(every)
  }
}

function readJsonl(file) {
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .flatMap((l) => {
      try {
        return l.trim() ? [JSON.parse(l)] : []
      } catch {
        return []
      }
    })
}

async function attachWs(portFn, pick = () => true, ms = 60000, label = 'ws') {
  const target = await until(
    async () => {
      const p = portFn()
      if (!p) return null
      try {
        const res = await fetch(`http://127.0.0.1:${p}/json/list`, { signal: AbortSignal.timeout(3000) })
        const list = await res.json()
        return list.find(pick) || null
      } catch {
        return null
      }
    },
    ms,
    180,
    label
  )
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((res, rej) => {
    ws.onopen = res
    ws.onerror = (e) => rej(new Error(`ws error ${label}: ${e.message || e}`))
  })
  let seq = 0
  const pending = new Map()
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(String(data))
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m.result ?? m.error)
      pending.delete(m.id)
    }
  }
  const call = (method, params = {}) =>
    new Promise((res, rej) => {
      const id = ++seq
      pending.set(id, res)
      ws.send(J({ id, method, params }))
      setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id)
          rej(new Error(`timeout ${method}`))
        }
      }, 30000).unref()
    })
  const run = async (expression) => {
    const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r?.exceptionDetails) {
      throw new Error(String(r.exceptionDetails.exception?.description || r.exceptionDetails.text).slice(0, 400))
    }
    return r?.result?.value
  }
  const close = () =>
    new Promise((res) => {
      ws.onclose = res
      try {
        ws.close()
      } catch {}
      setTimeout(res, 500).unref()
    })
  return { call, run, close }
}

// --- Preflight ---
const actualHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: workspace, encoding: 'utf8' }).trim()
if (expectedSha && actualHead !== expectedSha) {
  throw new Error(`HEAD mismatch: got ${actualHead}, expected ${expectedSha}`)
}
const electronVer = JSON.parse(fs.readFileSync(path.join(workspace, 'node_modules', 'electron', 'package.json'), 'utf8')).version
const initialCreds = credList()
if (credRead(TARGET_LEGACY) !== null || credRead(TARGET_UNIFIED) !== null) {
  throw new Error('Credential Manager already had an Antigravity entry before test start')
}
const probeTarget = 'orca:qa-preflight-probe'
credWrite('{"probe":"ok"}', probeTarget, 'qa')
const probeRead = credRead(probeTarget)
credDelete(probeTarget)
if (probeRead !== '{"probe":"ok"}' || credRead(probeTarget) !== null) {
  throw new Error('cred.exe round-trip failed')
}
const agyVerOut = spawnSync(agyExe, ['--version'], { encoding: 'utf8', windowsHide: true }).stdout.trim()
if (agyVerOut !== '1.6.5') throw new Error(`unexpected agy.exe --version: ${agyVerOut}`)
log({
  preflight: 'ok',
  head: actualHead,
  electron: electronVer,
  node: process.version,
  initialCredCount: initialCreds.length,
  antigravityCredsEmpty: true,
  credRoundTrip: true,
  agyVersion: agyVerOut
})

function readAppSwitchFails(appLogFile) {
  if (!fs.existsSync(appLogFile)) return { lines: 0, suppressedSum: 0, total: 0, samples: [] }
  const raw = fs.readFileSync(appLogFile, 'utf8')
  const marker = 'automatic account switch failed'
  let idx = 0
  let linesCount = 0
  let suppressedSum = 0
  const samples = []
  while ((idx = raw.indexOf(marker, idx)) !== -1) {
    linesCount++
    const chunk = raw.slice(idx, idx + 700)
    const sm = /suppressed:\s*(\d+)/.exec(chunk)
    const sup = sm ? Number(sm[1]) : 0
    suppressedSum += sup
    if (samples.length < 4) samples.push(clean(chunk.split(/\r?\n/).slice(0, 5).join(' | ').slice(0, 320)))
    idx += marker.length
  }
  return { lines: linesCount, suppressedSum, total: linesCount + suppressedSum, samples }
}

function readSavedSqlite(homeDir, sid) {
  const dataDir = path.join(homeDir, 'data')
  if (!fs.existsSync(dataDir)) return null
  const dbs = fs.readdirSync(dataDir, { recursive: true }).filter((f) => /\.(db|sqlite3?)$/i.test(String(f)))
  for (const rel of dbs) {
    let db
    try {
      db = new DatabaseSync(path.join(dataDir, String(rel)), { readOnly: true })
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='journal_items'").get()) continue
      const rows = db
        .prepare(
          'SELECT kind, message_role AS role, lifecycle_state AS state, payload_json AS p FROM journal_items WHERE session_id=? AND hidden=0 ORDER BY sequence, sequence_index, ordinal'
        )
        .all(sid)
      const out = []
      for (const r of rows) {
        const s = String(r.p || '')
        const p = JSON.parse(s)
        if (r.kind === 'turn') out.push('turn:' + (p.outcome ?? p.body?.outcome ?? p.state ?? r.state))
        else if (r.role === 'user') out.push('user:' + (/continue where you left off/i.test(s) ? 'continue' : /TRIGGER_LIMIT/.test(s) ? 'trigger' : 'msg'))
        else if (r.role === 'assistant') {
          const m = /Standin reply from account ([AB])/.exec(s)
          if (m) out.push('assistant:' + m[1])
        } else if (r.kind === 'status' && /usageLimitReached/.test(s)) out.push('status:usageLimitReached')
      }
      const rec = db.prepare('SELECT record_json AS r FROM agent_session_records WHERE session_id=?').get(sid)
      const rj = rec ? JSON.parse(String(rec.r)) : {}
      return { rows: out, provider: rj.provider, options: rj.options ?? null, launchedAccountId: rj.launchedAccount?.accountId ?? null }
    } catch {
      // ignore non-journal DBs
    } finally {
      try {
        db?.close()
      } catch {}
    }
  }
  return null
}

async function openInstance(caseName, slot, { bUsageInit } = {}) {
  const h = path.join(runnerTemp, 'r', `${version}-${caseName}`)
  const bin = path.join(h, 'bin')
  for (const d of ['bin', 'data', 'app', 'local', 'tmp', '.claude', '.codex', '.gemini', 'cache', 'config', 'state', 'share', 'work', 'repo']) {
    fs.mkdirSync(path.join(h, d), { recursive: true })
  }
  fs.writeFileSync(
    path.join(bin, 'stub.cjs'),
    `const [,,n,...a]=process.argv;require('fs').appendFileSync(${J(path.join(h, 'events.jsonl'))},JSON.stringify({at:Date.now(),standIn:n,args:a.slice(0,3)})+'\\n');process.exit(1)`
  )
  for (const a of OTHER_AGENTS) {
    fs.writeFileSync(path.join(bin, `${a}.cmd`), `@echo off\r\n"${process.execPath}" "%~dp0stub.cjs" ${a} %*\r\n`)
  }
  const repoDir = path.join(h, 'repo')
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# Demo\n')
  const gitEnv = { ...process.env, HOME: h, USERPROFILE: h, GIT_CONFIG_NOSYSTEM: '1' }
  for (const ga of [
    ['init', '-q', '-b', 'main'],
    ['config', 'user.name', 'Demo'],
    ['config', 'user.email', 'demo@example.test'],
    ['add', '.'],
    ['commit', '-q', '-m', 'init']
  ]) {
    execFileSync('git', ga, { cwd: repoDir, windowsHide: true, env: gitEnv })
  }

  const profile = JSON.parse(fs.readFileSync(path.join(checkDir, 'profile.json'), 'utf8'))
  profile.settings.telemetry = { ...(profile.settings.telemetry || {}), optedIn: false }
  Object.assign(profile.settings, {
    workspaceDir: path.join(h, 'work'),
    sidebarSectionsIntro: 'dismissed',
    unifiedSidebarIntro: 'dismissed',
    disabledTuiAgents: [],
    automaticAccountSwitching: true,
    nativeChatAutoContinueAfterUsageLimit: true,
    nativeChatAutoContinueAfterUsageLimitDefaultedOn: true,
    nativeChatQueueFollowUps: true,
    botFollowUps: 'queue',
    botsEnabled: true,
    agentDefaultSurface: 'chat',
    nativeChatInheritShellEnvironment: false,
    nativeChatProviders: { claude: false, codex: false, antigravity: true },
    antigravityChatAuth: { method: 'oauth-personal' }
  })
  profile.ui = { ...(profile.ui || {}), contextualToursAutoEligible: false }
  fs.writeFileSync(path.join(h, 'data', 'orca-data.json'), J(profile))
  fs.writeFileSync(path.join(h, 'guard.log'), '')
  fs.writeFileSync(path.join(h, 'requests.jsonl'), '')
  fs.writeFileSync(path.join(h, 'events.jsonl'), '')

  const mockPort = 19500 + slot * 4
  const cdpPort = mockPort + 1
  const ctlPath = path.join(h, 'ctl.json')
  const writeCtl = (obj) => {
    fs.writeFileSync(ctlPath + '.tmp', J(obj))
    fs.renameSync(ctlPath + '.tmp', ctlPath)
  }
  const initialBUsage = bUsageInit ? bUsageInit() : { gemini5h: 0.8, geminiWeekly: 0.8, tp5h: 0.8, tpWeekly: 0.8, resetSec: 4 * 3600 }
  writeCtl({
    usage: {
      A: { gemini5h: 0.8, geminiWeekly: 0.8, tp5h: 0.8, tpWeekly: 0.8, resetSec: 4 * 3600 },
      B: initialBUsage
    },
    turn: {
      A: { limit: false, resetIn: '4h0m0s' },
      B: { limit: false, resetIn: '4h0m0s' }
    }
  })

  const mockProc = spawn(process.execPath, [path.join(checkDir, 'agy-mock.mjs'), String(mockPort), h], {
    stdio: 'ignore',
    windowsHide: true
  })
  await until(() => readJsonl(path.join(h, 'requests.jsonl')).some((e) => e.listening === mockPort), 10000, 100, 'mock server')

  credDelete(TARGET_LEGACY)
  credDelete(TARGET_UNIFIED)
  credWrite(CRED_B, TARGET_LEGACY, 'antigravity')
  if (credRead(TARGET_LEGACY) !== CRED_B) throw new Error('failed to seed B in Credential Manager')

  const cleanPath = [
    bin,
    agyBin,
    'C:\\Program Files\\nodejs',
    'C:\\Program Files\\Git\\cmd',
    'C:\\Program Files\\Git\\bin',
    'C:\\Windows\\System32',
    'C:\\Windows',
    'C:\\Windows\\System32\\WindowsPowerShell\\v1.0'
  ].join(';')
  const whereAgy = spawnSync('where.exe', ['agy'], {
    encoding: 'utf8',
    env: { Path: cleanPath, PATHEXT: '.COM;.EXE;.BAT;.CMD', SystemRoot: 'C:\\Windows' },
    windowsHide: true
  })
    .stdout.trim()
    .split(/\r?\n/)[0]
  if (!whereAgy || whereAgy.toLowerCase() !== agyExe.toLowerCase()) {
    throw new Error(`agy resolution mismatch: ${whereAgy} !== ${agyExe}`)
  }

  const appEnv = {
    SystemRoot: 'C:\\Windows',
    SystemDrive: 'C:',
    windir: 'C:\\Windows',
    ComSpec: 'C:\\Windows\\System32\\cmd.exe',
    PATHEXT: '.COM;.EXE;.BAT;.CMD',
    OS: 'Windows_NT',
    NUMBER_OF_PROCESSORS: process.env.NUMBER_OF_PROCESSORS || '4',
    PROCESSOR_ARCHITECTURE: 'AMD64',
    ProgramData: 'C:\\ProgramData',
    ProgramFiles: 'C:\\Program Files',
    'ProgramFiles(x86)': 'C:\\Program Files (x86)',
    USERNAME: 'demo',
    COMPUTERNAME: 'DEMO',
    HOME: h,
    USERPROFILE: h,
    HOMEDRIVE: path.parse(h).root.slice(0, 2),
    HOMEPATH: h.slice(2),
    APPDATA: path.join(h, 'app'),
    LOCALAPPDATA: path.join(h, 'local'),
    TEMP: path.join(h, 'tmp'),
    TMP: path.join(h, 'tmp'),
    CLAUDE_CONFIG_DIR: path.join(h, '.claude'),
    CODEX_HOME: path.join(h, '.codex'),
    XDG_CONFIG_HOME: path.join(h, 'config'),
    XDG_CACHE_HOME: path.join(h, 'cache'),
    XDG_DATA_HOME: path.join(h, 'share'),
    XDG_STATE_HOME: path.join(h, 'state'),
    NODE_ENV: 'development',
    DO_NOT_TRACK: '1',
    HTTP_PROXY: `http://127.0.0.1:${mockPort}`,
    HTTPS_PROXY: `http://127.0.0.1:${mockPort}`,
    NO_PROXY: '127.0.0.1,localhost',
    ORCA_BACKGROUND_LAUNCH: '1',
    ORCA_E2E_HEADLESS: '1',
    ORCA_DEV_USER_DATA_PATH: path.join(h, 'data'),
    ORCA_E2E_USER_DATA_DIR: path.join(h, 'data'),
    ORCA_E2E_HOME_DIR: h,
    ORCA_TELEMETRY_DISABLED: '1',
    ORCA_E2E_QA_HOME: h,
    ORCA_E2E_QA_TOP: runnerTemp + '\\',
    ORCA_E2E_QA_BIN: bin,
    QA_MOCK_PORT: String(mockPort),
    QA_AGY_LOG: path.join(h, 'agy-events.jsonl'),
    Path: cleanPath
  }

  const appLogPath = path.join(h, 'app.log')
  const appOut = fs.openSync(appLogPath, 'a')
  const electronArgs = [
    `--remote-debugging-port=${cdpPort}`,
    '-r',
    path.join(checkDir, 'agy-guard.cjs'),
    '--disable-background-networking',
    '--ignore-certificate-errors',
    `--proxy-server=http://127.0.0.1:${mockPort}`,
    '--proxy-bypass-list=localhost,127.0.0.1',
    '--disable-gpu',
    workspace
  ]
  const launchAt = Date.now()
  const appProc = spawn(electronExe, electronArgs, {
    env: appEnv,
    cwd: workspace,
    windowsHide: true,
    stdio: ['ignore', appOut, appOut]
  })
  let appExited = null
  appProc.on('exit', (code, sig) => {
    appExited = { code, sig, at: Date.now() }
  })

  const copyLogs = () => {
    for (const [src, dst] of [
      [path.join(h, 'guard.log'), `agy-${version}-${caseName}-guard.jsonl`],
      [path.join(h, 'requests.jsonl'), `agy-${version}-${caseName}-requests.jsonl`],
      [path.join(h, 'agy-events.jsonl'), `agy-${version}-${caseName}-agy.jsonl`],
      [appLogPath, `agy-${version}-${caseName}-app.log`]
    ]) {
      try {
        if (fs.existsSync(src)) fs.copyFileSync(src, path.join(outDir, dst))
      } catch {}
    }
  }
  const killRaw = () => {
    try {
      appProc.kill('SIGKILL')
    } catch {}
    try {
      mockProc.kill()
    } catch {}
    try {
      fs.closeSync(appOut)
    } catch {}
    copyLogs()
  }

  try {
    const inspPort = () => {
      try {
        return JSON.parse(fs.readFileSync(path.join(h, 'insp'), 'utf8')).port
      } catch {
        return null
      }
    }
    const mainWs = await attachWs(inspPort, () => true, 60000, `${caseName} main inspector`)
    const pageWs = await attachWs(
      () => cdpPort,
      (t) => t.type === 'page' && /index\.html/.test(t.url || ''),
      60000,
      `${caseName} renderer CDP`
    )
    const run = pageWs.run
    await until(
      () => run('Boolean(window.api?.runtime?.call && window.api?.rateLimits?.refresh && document.querySelector("button"))').catch(() => false),
      45000,
      200,
      `${caseName} renderer API ready`
    )
    const eExpr = `process.getBuiltinModule('module').createRequire(${J(path.join(workspace, 'x.js'))})('electron')`
    const proof = await until(
      async () => {
        const p = await mainWs.run(
          `(()=>{const {app,BrowserWindow}=${eExpr};return {guard:globalThis.__qaGuard?.kind==='main',data:app.getPath('userData').toLowerCase()===${J(path.join(h, 'data').toLowerCase())},hidden:BrowserWindow.getAllWindows().every(w=>!w.isVisible()),bg:process.env.ORCA_BACKGROUND_LAUNCH==='1',noForceFile:!process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE}})()`
        )
        return p && Object.values(p).every(Boolean) ? p : null
      },
      20000,
      250,
      `${caseName} isolation proof`
    )
    await mainWs.close()
    await pageWs.call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false })
    await pageWs.call('Emulation.setFocusEmulationEnabled', { enabled: true })
    await run('window.api.app.awaitFirstWindowStartupServices?.().then(()=>true)').catch(() => {})
    await sleep(1500)
    log({ case: caseName, launched: true, ms: Date.now() - launchAt, proof })

    const rpc = async (method, params) => {
      const req = params === undefined || params === null ? { method } : { method, params }
      const r = await run(`window.api.runtime.call(${J(req)})`)
      if (!r || r.ok === false) throw new Error(`rpc ${method} failed: ${J(r?.error ?? r).slice(0, 400)}`)
      return r.result ?? r
    }
    const shown = `(e=>e.checkVisibility()&&e.getBoundingClientRect().width>0)`
    const at = (js) =>
      run(
        `(()=>{const e=${js};if(!e)return null;e.scrollIntoView?.({block:'nearest'});const r=e.getBoundingClientRect();return r.width?[r.x+r.width/2,r.y+r.height/2]:null})()`
      )
    const click = async (js, what, ms = 12000) => {
      const [x, y] = await until(() => at(js), ms, 150, `click ${what}`)
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
        await pageWs.call('Input.dispatchMouseEvent', {
          type,
          x,
          y,
          button: type === 'mouseMoved' ? 'none' : 'left',
          clickCount: type === 'mouseMoved' ? 0 : 1
        })
      }
      await sleep(300)
    }
    const byText = (t) =>
      `(()=>{const w=document.createTreeWalker(document.body,4);for(let x;x=w.nextNode();){const e=x.parentElement;if(x.data.trim()===${J(t)}&&e&&(${shown})(e))return e}})()`
    const box = `[...document.querySelectorAll('[data-native-chat-composer-scope] [contenteditable=true]')].find(${shown})`
    const key = async (k, code) => {
      for (const type of ['keyDown', 'keyUp']) {
        await pageWs.call('Input.dispatchKeyEvent', {
          type,
          key: k,
          code: k,
          windowsVirtualKeyCode: code,
          ...(k === 'Enter' && type === 'keyDown' ? { text: '\r' } : {})
        })
      }
    }
    const tidy = async () => {
      for (const t of ['Got it', 'Dismiss', 'Not now', 'No thanks', 'Later', 'Maybe later', 'Skip']) {
        const xy = await at(byText(t)).catch(() => null)
        if (xy) await click(byText(t), t, 2000).catch(() => {})
      }
    }
    const say = async (text) => {
      await tidy()
      await click(box, 'composer', 15000)
      await pageWs.call('Input.insertText', { text })
      await sleep(250)
      await key('Enter', 13)
      await sleep(600)
      const left = await run(`${box}?.innerText?.trim()??''`)
      if (left.includes(text)) {
        await key('Enter', 13)
        await sleep(500)
      }
    }
    const openChat = async (name, sid) => {
      await tidy()
      if (sid) {
        await rpc('agentSession.reveal', { sessionId: sid }).catch(() => {})
        const ok = await until(() => at(box), 6000, 150, `composer after reveal ${name}`).catch(() => null)
        if (ok) return
      }
      await click(byText(name), name, 12000)
      await until(() => at(box), 10000, 150, `composer for ${name}`)
    }
    const shot = async (label) => {
      await tidy()
      await sleep(300)
      const r = await Promise.race([pageWs.call('Page.captureScreenshot', { format: 'png', fromSurface: true }), sleep(8000)])
      if (r?.data) {
        const p = path.join(outDir, `agy-${version}-${caseName}-${label}.png`)
        fs.writeFileSync(p, Buffer.from(r.data, 'base64'))
        log({ case: caseName, shot: path.basename(p), ok: true })
        return path.basename(p)
      }
      return null
    }
    const readCard = () =>
      run(
        `(()=>{const t=s=>{const e=[...document.querySelectorAll(s)].find(${shown});return e?e.innerText.replace(/\\s+/g,' ').trim().slice(0,260):null};const body=document.body.innerText.replace(/\\s+/g,' ');return {card:t('[data-native-chat-usage-card]'),queue:t('[data-native-chat-queue]'),mentionsB:/ben@example\\.test/i.test(body),mentionsSwitched:/switched to/i.test(body)}})()`
      )
    const reqs = () => readJsonl(path.join(h, 'requests.jsonl'))
    const glog = () => readJsonl(path.join(h, 'guard.log'))
    const modelTurns = () => reqs().filter((r) => r.model === 'antigravity')
    const usageReqs = () => reqs().filter((r) => r.usage === 'antigravity')
    const refreshUsage = async () => {
      await run('Promise.race([window.api.rateLimits.refresh(), new Promise(r=>setTimeout(r,20000))]).then(()=>true)')
      return run('window.api.rateLimits.get().then(s=>s.antigravity)')
    }

    // Register B (already in Credential Manager), refresh B usage so Orca caches B's buckets
    const afterAddB = await rpc('accounts.antigravityAddCurrent', { runtime: 'host' })
    const idB = afterAddB.accounts?.find((a) => a.email === 'ben@example.test')?.id
    if (!idB) throw new Error(`failed to add B: ${J(afterAddB).slice(0, 300)}`)
    const uBeforeB = usageReqs().length
    const bRefreshAt = Date.now()
    let rlB = await refreshUsage()
    if (usageReqs().length === uBeforeB) {
      await sleep(1500)
      rlB = await refreshUsage()
    }
    log({ case: caseName, addedB: idB.slice(0, 8), rlBStatus: rlB?.status, bUsageCalls: usageReqs().length - uBeforeB })

    // Write A to real Windows Credential Manager, add A, select A, set order [A, B], refresh A usage
    credWrite(CRED_A, TARGET_LEGACY, 'antigravity')
    const afterAddA = await rpc('accounts.antigravityAddCurrent', { runtime: 'host' })
    const idA = afterAddA.accounts?.find((a) => a.email === 'ada@example.test')?.id
    if (!idA) throw new Error(`failed to add A: ${J(afterAddA).slice(0, 300)}`)
    await rpc('accounts.antigravitySelect', { target: { runtime: 'host' }, accountId: idA })
    await rpc('accounts.antigravityReorder', { target: { runtime: 'host' }, accountIds: [idA, idB] })
    await rpc('accounts.antigravityChatAuthDetect', null).catch(() => {})
    const accState = await until(
      async () => {
        const st = await rpc('accounts.antigravityList', { runtime: 'host' })
        return st.chatUsesAgy ? st : null
      },
      25000,
      500,
      `${caseName} chatUsesAgy`
    )
    const rlA = await refreshUsage()
    if (credRead(TARGET_LEGACY) !== CRED_A) throw new Error('Credential Manager did not hold A after setup')
    log({
      case: caseName,
      setupAccounts: 'ok',
      idA: idA.slice(0, 8),
      idB: idB.slice(0, 8),
      active: accState.activeAccountId === idA ? 'A' : accState.activeAccountId,
      chatUsesAgy: accState.chatUsesAgy,
      chatAgyVersion: accState.chatAgyVersion,
      rlAStatus: rlA?.status
    })

    // Create Antigravity bot chat "Fern" and wait for greeting turn on A
    const tBeforeBot = modelTurns().length
    const created = await rpc('bots.create', { name: 'Fern', agent: 'antigravity' })
    const botObj = created.bot ?? created
    const opened = await rpc('bots.chat.open', { botId: botObj.id })
    const sid = opened.sessionId
    await until(() => modelTurns().length > tBeforeBot, 45000, 200, `${caseName} Fern greeting turn`)
    await until(
      async () => {
        const show = await rpc('agent.show', { id: sid }).catch(() => null)
        const st = show?.places?.[0]?.state
        return st && !/working|running|starting/.test(st)
      },
      35000,
      250,
      `${caseName} Fern idle`
    )
    await sleep(800)
    log({ case: caseName, fernReady: true, sid: sid.slice(0, 12), turnsSoFar: modelTurns().length })

    const setFault = (on) => {
      const f = path.join(h, 'fault-b')
      if (on) fs.writeFileSync(f, '1')
      else fs.rmSync(f, { force: true })
    }
    const triggerLimit = async (bUsageOverride) => {
      writeCtl({
        usage: {
          A: { gemini5h: 0, geminiWeekly: 0.8, tp5h: 0.8, tpWeekly: 0.8, resetSec: 4 * 3600 },
          B: bUsageOverride || initialBUsage
        },
        turn: {
          A: { limit: true, resetIn: '4h0m0s' },
          B: { limit: false, resetIn: '4h0m0s' }
        }
      })
      const markTurns = modelTurns().length
      await openChat('Fern', sid)
      await say('Please run step one QASTART1 TRIGGER_LIMIT')
      const hit = await until(
        () => modelTurns().slice(markTurns).find((t) => t.acc === 'A' && t.limit === true),
        45000,
        100,
        `${caseName} A quota refusal turn`
      )
      await until(
        async () => {
          const hist = await rpc('agentSession.history', { sessionId: sid, direction: 'tail', limit: 40 })
          const items = hist?.page?.items ?? hist?.items ?? []
          return items.some((i) => /usageLimitReached/.test(J(i)))
        },
        30000,
        200,
        `${caseName} usageLimitReached saved`
      )
      return hit.at
    }

    const shutdown = async () => {
      setFault(false)
      await run('window.api.app.quit()').catch(() => {})
      const ok = await until(() => Boolean(appExited), 20000, 100, 'app quit').catch(() => false)
      if (!ok) {
        try {
          appProc.kill('SIGKILL')
        } catch {}
        await sleep(500)
      }
      await pageWs.close().catch(() => {})
      try {
        mockProc.kill()
      } catch {}
      try {
        fs.closeSync(appOut)
      } catch {}
      copyLogs()
      log({ case: caseName, stopped: true, graceful: ok, appExited })
    }

    return {
      h,
      idA,
      idB,
      sid,
      bRefreshAt,
      appLogPath,
      rpc,
      run,
      shot,
      readCard,
      reqs,
      glog,
      modelTurns,
      usageReqs,
      setFault,
      triggerLimit,
      shutdown
    }
  } catch (err) {
    killRaw()
    throw err
  }
}

const results = { version, head: actualHead, electron: electronVer, cases: {} }

// =========================================================================
// CASE a (5 min refused CredWriteW Win32 error 8) + CASE b (refusal ends)
// =========================================================================
{
  const inst = await openInstance('ab', 0)
  try {
    inst.setFault(true)
    const usageBeforeLimit = inst.usageReqs().length
    const limitAt = await inst.triggerLimit()
    log({ case: 'a', limitAtRelMs: limitAt - T00, observingMs: 305000 })

    const waitMs = Math.max(0, limitAt + 305_000 - Date.now())
    await sleep(waitMs)

    const cEnd = Date.now()
    const gDuring = inst.glog().filter((e) => e.at >= limitAt && e.at <= cEnd)
    const refusedCas = gDuring.filter((e) => e.credCas && e.refused)
    const wroteCasB = gDuring.filter((e) => e.credCas && !e.refused && e.incoming === 'B')
    const warns = gDuring.filter((e) => e.switchFailedWarn)
    const warnTotal = warns.reduce((s, e) => s + 1 + (e.suppressed || 0), 0)
    const appFails = readAppSwitchFails(inst.appLogPath)
    const usageDuring = inst.usageReqs().filter((r) => r.at >= limitAt && r.at <= cEnd)
    const bTurnsDuring = inst.modelTurns().filter((t) => t.at >= limitAt && t.at <= cEnd && t.acc === 'B')
    const cardState = await inst.readCard()
    const accAfter = await inst.rpc('accounts.antigravityList', { runtime: 'host' })
    const nativeAfter = credRead(TARGET_LEGACY)
    const cShot = await inst.shot('paused-a')

    results.cases.a = {
      credAddonWrapped: inst.glog().some((e) => e.credAddonWrapped),
      refusedCasCount: refusedCas.length,
      refusedTimestampsSec: refusedCas.map((e) => Number(((e.at - limitAt) / 1000).toFixed(1))),
      refusedStacksSample: refusedCas.slice(0, 2).map((e) => clean(e.stack || '')),
      wroteCasBCount: wroteCasB.length,
      warnPrints: warns.length,
      warnTotal,
      warnErrors: [...new Set(warns.map((e) => `${e.err} | cause=${e.cause}`))],
      appLogLines: appFails.lines,
      appLogTotal: appFails.total,
      usageRequestsDuring5m: usageDuring.length,
      usageRequestsTotal: inst.usageReqs().length - usageBeforeLimit,
      bTurnsDuring5m: bTurnsDuring.length,
      waitingCard: cardState.card,
      mentionsBInUi: cardState.mentionsB,
      mentionsSwitchedInUi: cardState.mentionsSwitched,
      activeAccount: accAfter.activeAccountId === inst.idA ? 'A' : accAfter.activeAccountId === inst.idB ? 'B' : accAfter.activeAccountId,
      selectedAccount: accAfter.selectedAccountId === inst.idA ? 'A' : accAfter.selectedAccountId === inst.idB ? 'B' : accAfter.selectedAccountId,
      currentEmail: accAfter.currentAccount?.email ?? null,
      credUnchangedA: nativeAfter === CRED_A,
      credSha: nativeAfter ? sha256(nativeAfter) : null,
      expectedASha: sha256(CRED_A),
      shot: cShot,
      blockedNet: inst.glog().filter((e) => e.blockedNet).length,
      refusedExternalProxy: inst.reqs().filter((e) => e.refused || e.refusedConnect).length
    }
    log({ RESULT: 'a', ...results.cases.a })

    // Case b: remove refusal, verify same conversation continues ONCE on B within ~70s
    const tClear = Date.now()
    const usageBeforeB = inst.usageReqs().length
    const casOkBefore = inst.glog().filter((e) => e.credCas && !e.refused && e.incoming === 'B').length
    const bTurnsBefore = inst.modelTurns().filter((t) => t.acc === 'B').length
    inst.setFault(false)
    log({ case: 'b', faultClearedAtRelMs: tClear - T00 })

    const writeEv = await until(
      () => inst.glog().filter((e) => e.credCas && !e.refused && e.incoming === 'B' && e.wrote === true)[casOkBefore],
      95000,
      200,
      'b CredWriteW B success'
    )
    const contTurn = await until(
      () => inst.modelTurns().filter((t) => t.acc === 'B')[bTurnsBefore],
      95000,
      200,
      'b continuation turn on B'
    )
    await sleep(20000)
    const bTurnsAfter = inst.modelTurns().filter((t) => t.acc === 'B').slice(bTurnsBefore)
    const accAfterB = await inst.rpc('accounts.antigravityList', { runtime: 'host' })
    const nativeAfterB = credRead(TARGET_LEGACY)
    const bShot = await inst.shot('moved-b')
    const savedB = readSavedSqlite(inst.h, inst.sid)

    results.cases.b = {
      writeLatencySec: Number(((writeEv.at - tClear) / 1000).toFixed(1)),
      continueLatencySec: Number(((contTurn.at - tClear) / 1000).toFixed(1)),
      bTurnsCount: bTurnsAfter.length,
      bTurnIsContinue: Boolean(contTurn.isContinue),
      usageRequestsDuringB: inst.usageReqs().length - usageBeforeB,
      activeAccount: accAfterB.activeAccountId === inst.idB ? 'B' : accAfterB.activeAccountId,
      selectedAccount: accAfterB.selectedAccountId === inst.idB ? 'B' : accAfterB.selectedAccountId,
      currentEmail: accAfterB.currentAccount?.email ?? null,
      credNowB: nativeAfterB === CRED_B,
      savedRows: savedB?.rows ?? null,
      shot: bShot
    }
    log({ RESULT: 'b', ...results.cases.b })
  } finally {
    await inst.shutdown()
  }
}

// =========================================================================
// CASE c (NEW): CredWriteW Win32 error 8 fails while B's 3p reset is ~30s away ->
// next try comes at the reset, and after a further failure the 60s pause holds again, no fast loop.
// =========================================================================
{
  let tpResetAt = 0
  const inst = await openInstance('c', 1, {
    bUsageInit: () => {
      tpResetAt = Date.now() + 50_000
      return { gemini5h: 0.8, geminiWeekly: 0.8, tp5h: 0, tpWeekly: 0.8, resetSec: 4 * 3600, tpResetAt }
    }
  })
  try {
    inst.setFault(true)
    const usageBefore = inst.usageReqs().length
    const limitAt = await inst.triggerLimit()
    const try1 = await until(
      () => inst.glog().find((e) => e.at >= limitAt && e.credCas && e.refused),
      30000,
      100,
      'c first refused CredWriteW'
    )
    const resetOffsetSec = Number(((tpResetAt - try1.at) / 1000).toFixed(1))
    const savedMeta = readSavedSqlite(inst.h, inst.sid)
    log({ case: 'c', try1RelMs: try1.at - T00, resetOffsetSec, recordOptions: savedMeta?.options ?? null })

    // Observe until 95s past tpResetAt to prove retry at reset + 60s pause holding after the further failure.
    const obsEnd = tpResetAt + 95_000
    await sleep(Math.max(1000, obsEnd - Date.now()))

    const refused = inst.glog().filter((e) => e.at >= limitAt && e.credCas && e.refused)
    const ts = refused.map((e) => e.at)
    const triesBeforeResetAfterTry1 = ts.filter((t) => t > try1.at + 2000 && t < tpResetAt - 500)
    const atOrAfterReset = ts.filter((t) => t >= tpResetAt - 500)
    const resetTry = atOrAfterReset[0] ?? null
    const nextTryAfterReset = atOrAfterReset[1] ?? null
    const triesWithin55sAfterResetTry = resetTry ? atOrAfterReset.filter((t) => t > resetTry + 1200 && t < resetTry + 55_000).length : null
    const nativeAfter = credRead(TARGET_LEGACY)

    results.cases.c = {
      resetOffsetSec,
      recordOptions: savedMeta?.options ?? null,
      totalRefusedCas: refused.length,
      tryTimestampsFromTry1Sec: ts.map((t) => Number(((t - try1.at) / 1000).toFixed(1))),
      tryTimestampsFromResetSec: ts.map((t) => Number(((t - tpResetAt) / 1000).toFixed(1))),
      triesBeforeResetAfterTry1: triesBeforeResetAfterTry1.length,
      resetTrySecFromReset: resetTry ? Number(((resetTry - tpResetAt) / 1000).toFixed(1)) : null,
      triesWithin55sAfterResetTry,
      postResetGapSec: resetTry && nextTryAfterReset ? Number(((nextTryAfterReset - resetTry) / 1000).toFixed(1)) : null,
      usageRequestsDuringC: inst.usageReqs().length - usageBefore,
      credUnchangedA: nativeAfter === CRED_A
    }
    log({ RESULT: 'c', ...results.cases.c })
  } finally {
    await inst.shutdown()
  }
}

// =========================================================================
// CASE d: No fault -> normal switch of one chat works as on main
// =========================================================================
{
  const inst = await openInstance('d', 2)
  try {
    inst.setFault(false)
    const usageBefore = inst.usageReqs().length
    const bTurnsBefore = inst.modelTurns().filter((t) => t.acc === 'B').length
    const casOkBefore = inst.glog().filter((e) => e.credCas && !e.refused && e.incoming === 'B').length

    const limitAt = await inst.triggerLimit()
    const writeEv = await until(
      () => inst.glog().filter((e) => e.credCas && !e.refused && e.incoming === 'B' && e.wrote === true)[casOkBefore],
      40000,
      120,
      'd normal CredWriteW B'
    )
    const contTurn = await until(
      () => inst.modelTurns().filter((t) => t.acc === 'B')[bTurnsBefore],
      45000,
      200,
      'd normal continuation on B'
    )
    await sleep(15000)
    const bTurnsAfter = inst.modelTurns().filter((t) => t.acc === 'B').slice(bTurnsBefore)
    const refusedCount = inst.glog().filter((e) => e.credCas && e.refused).length
    const accAfter = await inst.rpc('accounts.antigravityList', { runtime: 'host' })
    const nativeAfter = credRead(TARGET_LEGACY)
    const savedD = readSavedSqlite(inst.h, inst.sid)

    results.cases.d = {
      refusedCasCount: refusedCount,
      writeLatencySec: Number(((writeEv.at - limitAt) / 1000).toFixed(1)),
      continueLatencySec: Number(((contTurn.at - limitAt) / 1000).toFixed(1)),
      bTurnsCount: bTurnsAfter.length,
      bTurnIsContinue: Boolean(contTurn.isContinue),
      usageRequestsAfterLimit: inst.usageReqs().length - usageBefore,
      activeAccount: accAfter.activeAccountId === inst.idB ? 'B' : accAfter.activeAccountId,
      selectedAccount: accAfter.selectedAccountId === inst.idB ? 'B' : accAfter.selectedAccountId,
      credNowB: nativeAfter === CRED_B,
      savedRows: savedD?.rows ?? null
    }
    log({ RESULT: 'd', ...results.cases.d })
  } finally {
    await inst.shutdown()
  }
}

credDelete(TARGET_LEGACY)
credDelete(TARGET_UNIFIED)
const finalCreds = credList()
results.cleanup = {
  antigravityCredGone: credRead(TARGET_LEGACY) === null && credRead(TARGET_UNIFIED) === null,
  finalCredCount: finalCreds.length
}
fs.writeFileSync(path.join(outDir, `summary-agy-${version}.json`), J(results, null, 2))
log({ DONE: true, version, cleanup: results.cleanup })
