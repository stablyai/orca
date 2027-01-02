// Hosted Windows Claude+Codex QA driver for PR #99619 repeat run.
// Usage: node cc-run.mjs <main|pr> <ab|cd>
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { sleep, J, checkDir, workspace, runnerTemp, PS, home, fixCodexBAuth, envFor, electronExe, lines } from './cc-lib.mjs'

const version = process.argv[2] // 'main' | 'pr'
const part = process.argv[3] // 'ab' | 'cd' | 'd'
if (!['main', 'pr'].includes(version) || !['ab', 'cd', 'd'].includes(part)) {
  throw new Error('usage: node cc-run.mjs <main|pr> <ab|cd|d>')
}
if (fs.readFileSync(path.join(checkDir, `preflight-${version}.ok`), 'utf8').trim() !== 'ok') {
  throw new Error('isolation preflight not proven')
}

const outDir = process.env.OUT_DIR || path.join(runnerTemp, 'results')
const expectedSha = process.env.EXPECTED_SHA || ''
fs.mkdirSync(outDir, { recursive: true })
const T00 = Date.now()
const clean = (s) =>
  String(s)
    .replaceAll(runnerTemp, '<temp>')
    .replaceAll(workspace, '<repo>')
    .replace(/[A-Za-z]:\\Users\\[^\\\s"]+/gi, '<user>')

const actualHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: workspace, encoding: 'utf8' }).trim()
if (expectedSha && actualHead !== expectedSha) {
  throw new Error(`HEAD mismatch: got ${actualHead}, expected ${expectedSha}`)
}
const electronVer = JSON.parse(fs.readFileSync(path.join(workspace, 'node_modules', 'electron', 'package.json'), 'utf8')).version

const runLogPath = path.join(outDir, `cc-${version}-${part}.jsonl`)
fs.writeFileSync(runLogPath, '')
function log(obj) {
  const line = clean(J({ at: Date.now() - T00, ver: version, part, ...obj }))
  console.log(line.slice(0, 1200))
  fs.appendFileSync(runLogPath, line + '\n')
}

const sec = () => Math.floor(Date.now() / 1000)
const H5 = () => sec() + 5 * 3600
const D3 = () => sec() + 3 * 86400
const opId = () => `${Date.now()}-${crypto.randomBytes(16).toString('hex')}`

async function until(fn, ms = 30000, every = 150, what = 'condition') {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) throw new Error(`deadline waiting for ${what}`)
    await sleep(every)
  }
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

function collapseTimestamps(ts, windowMs = 1000) {
  const out = []
  for (const t of ts) {
    if (!out.length || t - out[out.length - 1] > windowMs) out.push(t)
  }
  return out
}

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
    if (samples.length < 4) samples.push(clean(chunk.split(/\r?\n/).slice(0, 4).join(' | ').slice(0, 280)))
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
        else if (r.role === 'user') out.push('user:' + (/continue where you left off/i.test(s) ? 'continue' : 'msg'))
        else if (r.role === 'assistant') out.push('assistant:' + (/Carrying on/i.test(s) ? 'continue' : 'reply'))
        else if (r.kind === 'status' && /usageLimitReached/.test(s)) out.push('status:usageLimitReached')
      }
      return { rows: out }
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

async function openInstance(caseName, slot, opts = {}) {
  const ports = 19600 + slot * 4
  const [CDP, MOCK, SINK] = [ports, ports + 1, ports + 2]
  const h = home({
    name: `${version}-${caseName}`,
    mock: MOCK,
    settings: opts.settings || {},
    real: true,
    codexBAuthFault: Boolean(opts.codexBAuthFault)
  })
  const r5 = H5()
  const d3 = D3()
  fs.writeFileSync(
    path.join(h, 'control.json'),
    J({
      usage: {
        codex: {
          a: { session: 10, weekly: 10, sessionReset: r5, weeklyReset: d3, credits: 0, ...opts.codexA },
          b: { session: 10, weekly: 10, sessionReset: r5, weeklyReset: d3, credits: 0, ...opts.codexB }
        },
        claude: {
          a: { session: 10, weekly: 10, sessionReset: r5, weeklyReset: d3, ...opts.claudeA },
          b: { session: 10, weekly: 10, sessionReset: r5, weeklyReset: d3, ...opts.claudeB }
        }
      },
      chats: {},
      release: []
    })
  )
  execFileSync('C:\\Program Files\\Git\\bin\\bash.exe', [path.join(checkDir, 'certs.sh').replaceAll('\\', '/'), h.replaceAll('\\', '/')], {
    windowsHide: true,
    env: { ...process.env, HOME: h }
  })

  const kids = []
  for (const args of [
    ['cc-mock.mjs', String(MOCK), h],
    ['cc-sink.mjs', String(SINK), String(MOCK), h]
  ]) {
    kids.push(spawn(process.execPath, [path.join(checkDir, args[0]), ...args.slice(1)], { stdio: 'ignore', windowsHide: true }))
  }
  const srv = () => lines(path.join(h, 'server.jsonl'))
  const glog = () => lines(path.join(h, 'guard.log'))
  await until(() => srv().some((e) => e.listening === MOCK), 10000, 100, `${caseName} mock`)

  const appLogPath = path.join(h, 'app.log')
  const appOut = fs.openSync(appLogPath, 'a')
  const appEnv = envFor(h, SINK, { real: true })
  const electronArgs = [
    `--remote-debugging-port=${CDP}`,
    '-r',
    path.join(checkDir, 'cc-guard.cjs'),
    '--password-store=basic',
    '--use-mock-keychain',
    '--disable-background-networking',
    '--ignore-certificate-errors',
    `--proxy-server=http://127.0.0.1:${SINK}`,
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

  const lockers = []
  const unlockAll = async () => {
    while (lockers.length) {
      const l = lockers.pop()
      try {
        l.kill()
      } catch {}
    }
    await sleep(400)
  }

  const copyLogs = () => {
    for (const [src, dst] of [
      [path.join(h, 'guard.log'), `cc-${version}-${caseName}-guard.jsonl`],
      [path.join(h, 'server.jsonl'), `cc-${version}-${caseName}-server.jsonl`],
      [path.join(h, 'sink.log'), `cc-${version}-${caseName}-sink.log`],
      [appLogPath, `cc-${version}-${caseName}-app.log`]
    ]) {
      try {
        if (fs.existsSync(src)) fs.copyFileSync(src, path.join(outDir, dst))
      } catch {}
    }
  }
  const killRaw = async () => {
    await unlockAll().catch(() => {})
    try {
      appProc.kill('SIGKILL')
    } catch {}
    for (const k of kids) {
      try {
        k.kill()
      } catch {}
    }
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
      () => CDP,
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
          `(()=>{const {app,BrowserWindow}=${eExpr};return {guard:globalThis.__qaGuard?.kind==='main',data:app.getPath('userData').toLowerCase()===${J(path.join(h, 'data').toLowerCase())},hidden:BrowserWindow.getAllWindows().every(w=>!w.isVisible()),bg:process.env.ORCA_BACKGROUND_LAUNCH==='1'}})()`
        )
        return p && Object.values(p).every(Boolean) ? p : null
      },
      20000,
      250,
      `${caseName} isolation proof`
    )
    await mainWs.close()
    await pageWs.call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
    await pageWs.call('Emulation.setFocusEmulationEnabled', { enabled: true })
    await run('window.api.app.awaitFirstWindowStartupServices?.().then(()=>true)').catch(() => {})
    await sleep(1500)
    log({ case: caseName, launched: true, ms: Date.now() - launchAt, proof })

    const ctl = (f) => {
      const F = path.join(h, 'control.json')
      const c = JSON.parse(fs.readFileSync(F, 'utf8'))
      f(c)
      fs.writeFileSync(F + '.n', J(c))
      fs.renameSync(F + '.n', F)
    }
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
    const box = `[...document.querySelectorAll('[data-native-chat-composer-scope] [contenteditable=true],[contenteditable=true]')].filter(${shown}).at(-1)`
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
    const shot = async (label) => {
      await tidy()
      await sleep(300)
      const r = await Promise.race([pageWs.call('Page.captureScreenshot', { format: 'png', fromSurface: true }), sleep(8000)])
      if (r?.data) {
        const p = path.join(outDir, `cc-${version}-${caseName}-${label}.png`)
        fs.writeFileSync(p, Buffer.from(r.data, 'base64'))
        log({ case: caseName, shot: path.basename(p), ok: true })
        return path.basename(p)
      }
      return null
    }
    const turns = (tag, from = 0) => srv().slice(from).filter((e) => e.turn && !e.aux && (tag === null || e.tag === tag))
    const usageReqs = (prov, from = 0) => srv().slice(from).filter((e) => e.usage === prov)
    const refresh = async (inactive = false) => {
      await run(
        `Promise.race([(async()=>{await window.api.rateLimits.refresh();if(${J(inactive)}){await window.api.rateLimits.fetchInactiveCodexAccounts?.(true).catch(()=>{});await window.api.rateLimits.fetchInactiveClaudeAccounts?.(false,true).catch(()=>{})}})(),new Promise(r=>setTimeout(r,20000))]).then(()=>true)`
      ).catch(() => {})
    }
    const switchState = () =>
      run(
        `(async()=>{const s=await window.api.settings.get();const rl=await window.api.rateLimits.get();return {activeCodex:s.activeCodexManagedAccountIdsByRuntime?.host??s.activeCodexManagedAccountId??null,activeClaude:s.activeClaudeManagedAccountIdsByRuntime?.host??s.activeClaudeManagedAccountId??null,autoSwitch:s.automaticAccountSwitching,cooldowns:s.accountCooldowns,codexRl:{st:rl.codex?.status,s:rl.codex?.session?.usedPercent??null},claudeRl:{st:rl.claude?.status,s:rl.claude?.session?.usedPercent??null}}})()`
      )
    const card = () =>
      run(
        `(()=>{const t=s=>{const e=[...document.querySelectorAll(s)].find(${shown});return e?e.innerText.replace(/\\s+/g,' ').trim().slice(0,260):null};return {card:t('[data-native-chat-usage-card]'),queue:t('[data-native-chat-queue]')}})()`
      )
    const createBot = async (label, agent) => {
      const m = srv().length
      const r = await rpc('bots.create', { name: label, agent })
      const botObj = r.bot ?? r
      await until(() => srv().slice(m).some((e) => e.turn === agent && !e.aux), 45000, 200, `${label} first turn`)
      const opened = await rpc('bots.chat.open', { botId: botObj.id })
      const sid = opened.sessionId
      await until(
        async () => {
          const show = await rpc('agent.show', { id: sid }).catch(() => null)
          const st = show?.places?.[0]?.state
          return st && !/working|running|starting/.test(st)
        },
        35000,
        250,
        `${label} idle`
      ).catch(() => {})
      await sleep(800)
      log({ case: caseName, bot: label, agent, sid: sid.slice(0, 12) })
      return { label, agent, sid, botId: botObj.id }
    }
    const triggerLimit = async (chat, tag, mode, reset, extraCfg = {}) => {
      ctl((k) => {
        k.chats[tag] = { byAccount: { a: { mode, reset, ...extraCfg }, b: { mode: 'ok' } } }
      })
      await openChat(chat.label, chat.sid)
      const m = srv().length
      await say(`Please start the ${chat.label} work [k:${tag}]`)
      const hit = await until(() => turns(tag, m).find((e) => e.account === 'a' && e.mode === mode), 45000, 120, `${tag} 429 turn`)
      await until(
        async () => {
          const hist = await rpc('agentSession.history', { sessionId: chat.sid, direction: 'tail', limit: 40 })
          const items = hist?.page?.items ?? hist?.items ?? []
          return items.some((i) => /usageLimitReached/.test(J(i)))
        },
        30000,
        200,
        `${tag} usageLimitReached saved`
      )
      return hit.at
    }

    // Lock a Windows file using PowerShell [IO.File]::Open with configurable FileShare ('Read' or 'None').
    const lockFile = async (filePath, share = 'Read', tag = 'lock') => {
      const readyFile = path.join(h, 'tmp', `${tag}.ready`)
      try {
        fs.unlinkSync(readyFile)
      } catch {}
      const access = share === 'None' ? 'ReadWrite' : 'Read'
      const script = `$s=[IO.File]::Open(${J(filePath)},[IO.FileMode]::Open,[IO.FileAccess]::${access},[IO.FileShare]::${share});Set-Content ${J(readyFile)} 'LOCKED';while($true){Start-Sleep 1}`
      const proc = spawn(PS, ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, stdio: 'ignore' })
      lockers.push(proc)
      await until(() => fs.existsSync(readyFile), 10000, 100, `file lock ${tag}`)
      log({ case: caseName, locked: path.basename(filePath), share })
      return proc
    }

    let wtId = null
    const ensureRepo = async () => {
      if (wtId) return wtId
      wtId = await run(
        `(async()=>{const a=await window.api.repos.add({path:${J(path.join(h, 'repo'))},kind:'git'});if(a.error)throw Error(a.error);return a.repo.id+'::'+a.repo.path})()`
      )
      return wtId
    }

    const shutdown = async () => {
      await unlockAll()
      await run('window.api.app.quit()').catch(() => {})
      const ok = await until(() => Boolean(appExited), 20000, 100, 'app quit').catch(() => false)
      if (!ok) {
        try {
          appProc.kill('SIGKILL')
        } catch {}
        await sleep(500)
      }
      await pageWs.close().catch(() => {})
      for (const k of kids) {
        try {
          k.kill()
        } catch {}
      }
      try {
        fs.closeSync(appOut)
      } catch {}
      copyLogs()
      const g = glog()
      const sinkBlocked = fs.existsSync(path.join(h, 'sink.log'))
        ? fs
            .readFileSync(path.join(h, 'sink.log'), 'utf8')
            .split('\n')
            .filter((l) => /BLOCKED/.test(l))
            .slice(0, 10)
        : []
      const isolation = {
        credentialCallsBlocked: g.filter((x) => x.credential).length,
        realCredentialReads: g.filter((x) => x.credential && !x.blocked).length,
        blockedSockets: [...new Set(g.filter((x) => x.blockedNet).map((x) => x.blockedNet))],
        refused: [...new Set(g.filter((x) => x.refused).map((x) => x.refused + ' ' + x.file))],
        standIns: [...new Set(lines(path.join(h, 'events')).map((e) => e.standIn))],
        sinkBlockedCount: sinkBlocked.length
      }
      log({ case: caseName, stopped: true, graceful: ok, isolation })
      return isolation
    }

    return {
      h,
      appLogPath,
      ctl,
      rpc,
      run,
      srv,
      glog,
      turns,
      usageReqs,
      refresh,
      switchState,
      card,
      createBot,
      openChat,
      say,
      shot,
      triggerLimit,
      lockFile,
      unlockAll,
      ensureRepo,
      shutdown
    }
  } catch (err) {
    await killRaw()
    throw err
  }
}

const results = { version, part, head: actualHead, electron: electronVer, cases: {} }

if (part === 'ab') {
  // =========================================================================
  // Case a+b: Codex failing switch for 5 min (B auth.json omits email), then remove fault
  // =========================================================================
  {
    const inst = await openInstance('codex-ab', 0, { codexBAuthFault: true })
    try {
      await inst.refresh(true)
      await sleep(1200)
      const ada = await inst.createBot('Ada', 'codex')
      const R5 = H5()
      inst.ctl((k) => {
        k.usage.codex.a = { session: 100, weekly: 10, sessionReset: R5, weeklyReset: D3(), credits: 0 }
        k.usage.codex.b = { session: 10, weekly: 10, sessionReset: R5, weeklyReset: D3(), credits: 0 }
      })
      await inst.refresh(true)
      await sleep(800)
      const usageBefore = inst.usageReqs('codex').length
      const limitAt = await inst.triggerLimit(ada, 'ab_cx', 'limit-300', R5)
      await sleep(14000)
      await inst.openChat('Ada', ada.sid)
      await sleep(400)
      const cardPaused = await inst.card()
      const shotPaused = await inst.shot('paused-a')

      const waitMs = Math.max(1000, limitAt + 305_000 - Date.now())
      await sleep(waitMs)
      const cEnd = Date.now()
      const gDuring = inst.glog().filter((e) => e.at >= limitAt && e.at <= cEnd)
      const authReads = gDuring.filter((e) => e.codexSelectAuthRead)
      const warns = gDuring.filter((e) => e.switchFailedWarn)
      const warnTotal = warns.reduce((s, e) => s + 1 + (e.suppressed || 0), 0)
      const appFails = readAppSwitchFails(inst.appLogPath)
      const usageDuring = inst.usageReqs('codex').filter((e) => e.at >= limitAt && e.at <= cEnd).length
      const bTurnsDuring = inst.turns('ab_cx').filter((e) => e.at >= limitAt && e.at <= cEnd && e.account === 'b').length
      const st5 = await inst.switchState()

      results.cases.codex_a = {
        tries: authReads.length,
        tryTimestampsSec: authReads.map((e) => Number(((e.at - limitAt) / 1000).toFixed(1))),
        warnPrints: warns.length,
        warnTotal,
        appLogLines: appFails.lines,
        appLogTotal: appFails.total,
        usageDuring5m: usageDuring,
        usageTotal: inst.usageReqs('codex').length - usageBefore,
        bTurnsDuring5m: bTurnsDuring,
        activeCodex: st5.activeCodex,
        waitingCard: cardPaused.card,
        shot: shotPaused
      }
      log({ RESULT: 'codex_a', ...results.cases.codex_a })

      // Case b: remove fault, verify move to B + single continue within ~70s
      const tFix = Date.now()
      const mFix = inst.srv().length
      fixCodexBAuth(inst.h)
      log({ case: 'codex-b', faultRemoved: true })
      const bTurn = await until(
        async () => {
          const ts = inst.turns('ab_cx', mFix).filter((e) => e.account === 'b' && e.mode === 'ok')
          const st = await inst.switchState()
          return st.activeCodex === 'fake-acct-b' && ts.length ? ts[0] : null
        },
        90000,
        250,
        'codex-b move and continue on B'
      ).catch(() => null)
      await sleep(15000)
      const afterTurns = inst.turns('ab_cx', mFix).filter((e) => e.account === 'b' && e.mode === 'ok')
      await inst.openChat('Ada', ada.sid)
      await sleep(400)
      const shotMoved = await inst.shot('moved-b')
      const saved = readSavedSqlite(inst.h, ada.sid)
      results.cases.codex_b = {
        moved: Boolean(bTurn),
        continueLatencySec: bTurn ? Number(((bTurn.at - tFix) / 1000).toFixed(1)) : null,
        bTurnsCount: afterTurns.length,
        activeCodex: (await inst.switchState()).activeCodex,
        usageAfterFix: inst.usageReqs('codex', mFix).length,
        savedRows: saved?.rows ?? null,
        shot: shotMoved
      }
      log({ RESULT: 'codex_b', ...results.cases.codex_b })
    } finally {
      results.cases.codex_ab_iso = await inst.shutdown()
    }
  }

  // =========================================================================
  // Case a+b: Claude failing switch for 5 min (FileShare.Read lock on selected-host), then unlock
  // =========================================================================
  {
    const inst = await openInstance('claude-ab', 1)
    try {
      await inst.refresh(true)
      await sleep(1200)
      const cleo = await inst.createBot('Cleo', 'claude')
      const ptrPath = path.join(inst.h, 'data', 'claude-profiles', 'selected-host')
      await until(() => fs.existsSync(ptrPath) && fs.readFileSync(ptrPath, 'utf8').includes('qa-claude-a'), 15000, 150, 'selected-host')
      await inst.lockFile(ptrPath, 'Read', 'claude-ptr')
      const R5 = H5()
      inst.ctl((k) => {
        k.usage.claude.a = { session: 100, weekly: 10, sessionReset: R5, weeklyReset: D3() }
        k.usage.claude.b = { session: 10, weekly: 10, sessionReset: R5, weeklyReset: D3() }
      })
      await inst.refresh(true)
      await sleep(800)
      const usageBefore = inst.usageReqs('claude').length
      const limitAt = await inst.triggerLimit(cleo, 'ab_cl', 'limit-300', R5)
      await sleep(14000)
      await inst.openChat('Cleo', cleo.sid)
      await sleep(400)
      const cardPaused = await inst.card()
      const shotPaused = await inst.shot('paused-a')

      const waitMs = Math.max(1000, limitAt + 305_000 - Date.now())
      await sleep(waitMs)
      const cEnd = Date.now()
      const gDuring = inst.glog().filter((e) => e.at >= limitAt && e.at <= cEnd)
      const ptrWrites = gDuring.filter((e) => e.claudePointerWriteTry).map((e) => e.at)
      const switchTries = collapseTimestamps(ptrWrites, 1000)
      const warns = gDuring.filter((e) => e.switchFailedWarn)
      const warnTotal = warns.reduce((s, e) => s + 1 + (e.suppressed || 0), 0)
      const appFails = readAppSwitchFails(inst.appLogPath)
      const usageDuring = inst.usageReqs('claude').filter((e) => e.at >= limitAt && e.at <= cEnd).length
      const bTurnsDuring = inst.turns('ab_cl').filter((e) => e.at >= limitAt && e.at <= cEnd && e.account === 'b').length
      const st5 = await inst.switchState()

      results.cases.claude_a = {
        tries: switchTries.length,
        ptrWriteCalls: ptrWrites.length,
        tryTimestampsSec: switchTries.map((t) => Number(((t - limitAt) / 1000).toFixed(1))),
        warnPrints: warns.length,
        warnTotal,
        appLogLines: appFails.lines,
        appLogTotal: appFails.total,
        usageDuring5m: usageDuring,
        usageTotal: inst.usageReqs('claude').length - usageBefore,
        bTurnsDuring5m: bTurnsDuring,
        activeClaude: st5.activeClaude,
        waitingCard: cardPaused.card,
        shot: shotPaused
      }
      log({ RESULT: 'claude_a', ...results.cases.claude_a })

      // Case b: unlock pointer, verify move to B + single continue within ~70s
      const tFix = Date.now()
      const mFix = inst.srv().length
      await inst.unlockAll()
      log({ case: 'claude-b', faultRemoved: true })
      const bTurn = await until(
        async () => {
          const ts = inst.turns('ab_cl', mFix).filter((e) => e.account === 'b' && e.mode === 'ok')
          const st = await inst.switchState()
          return st.activeClaude === 'qa-claude-b' && ts.length ? ts[0] : null
        },
        90000,
        250,
        'claude-b move and continue on B'
      ).catch(() => null)
      await sleep(15000)
      const afterTurns = inst.turns('ab_cl', mFix).filter((e) => e.account === 'b' && e.mode === 'ok')
      await inst.openChat('Cleo', cleo.sid)
      await sleep(400)
      const shotMoved = await inst.shot('moved-b')
      const saved = readSavedSqlite(inst.h, cleo.sid)
      results.cases.claude_b = {
        moved: Boolean(bTurn),
        continueLatencySec: bTurn ? Number(((bTurn.at - tFix) / 1000).toFixed(1)) : null,
        bTurnsCount: afterTurns.length,
        activeClaude: (await inst.switchState()).activeClaude,
        usageAfterFix: inst.usageReqs('claude', mFix).length,
        savedRows: saved?.rows ?? null,
        shot: shotMoved
      }
      log({ RESULT: 'claude_b', ...results.cases.claude_b })
    } finally {
      results.cases.claude_ab_iso = await inst.shutdown()
    }
  }
}

if (part === 'cd') {
  // =========================================================================
  // Case c (Codex): switch fails (A .orca-managed-home locked FileShare.None) while B's reset is ~30s away
  // =========================================================================
  {
    const inst = await openInstance('codex-c', 2)
    try {
      await inst.refresh(true)
      await sleep(1000)
      const ada = await inst.createBot('Ada', 'codex')
      const RShort = sec() + 42
      const R5 = H5()
      const mUsage = inst.srv().length
      inst.ctl((k) => {
        k.usage.codex.a = { session: 100, weekly: 10, sessionReset: R5, weeklyReset: D3(), credits: 0 }
        k.usage.codex.b = { session: 100, weekly: 10, sessionReset: RShort, weeklyReset: D3(), credits: 0 }
        k.chats.cc_cx = { byAccount: { a: { mode: 'limit-300', reset: R5, hold: 'cx-hold' }, b: { mode: 'ok' } } }
      })
      await inst.refresh(true)
      await until(() => inst.usageReqs('codex', mUsage).some((e) => e.account === 'b' && e.session === 100), 15000, 150, 'codex B spent usage read')
      const mStart = inst.srv().length
      await inst.openChat('Ada', ada.sid)
      await inst.say('Please run case c codex [k:cc_cx]')
      await until(() => inst.srv().slice(mStart).some((e) => e.arrived === 'codex' && e.account === 'a' && e.tag === 'cc_cx'), 40000, 100, 'cc_cx arrived')

      const cxHomeA = path.join(inst.h, 'data', 'codex-accounts', 'fake-acct-a', 'home')
      const markerPath = fs.existsSync(path.join(cxHomeA, '.orca-managed-home-linked'))
        ? path.join(cxHomeA, '.orca-managed-home-linked')
        : path.join(cxHomeA, '.orca-managed-home')
      await inst.lockFile(markerPath, 'None', 'codex-marker')
      inst.ctl((k) => {
        k.release = [...(k.release || []), 'cx-hold']
      })

      const hit = await until(() => inst.turns('cc_cx', mStart).find((e) => e.account === 'a' && e.mode === 'limit-300'), 30000, 100, 'cc_cx 429')
      const limitAt = hit.at
      const try1Ev = await until(
        () => inst.glog().find((e) => e.at >= limitAt && e.codexManagedHomeFail === 'codex-switch'),
        30000,
        120,
        'codex-c try 1'
      )
      const resetMs = RShort * 1000
      const resetOffsetSec = Number(((resetMs - try1Ev.at) / 1000).toFixed(1))
      log({ case: 'codex-c', try1RelMs: try1Ev.at - T00, resetOffsetSec })

      // Wait until reset passes, then keep observing 90s past reset to prove 60s pause holds after reset retry fails.
      const untilReset = Math.max(0, resetMs - Date.now() + 200)
      await sleep(untilReset)
      inst.ctl((k) => {
        k.usage.codex.b = { session: 10, weekly: 10, sessionReset: H5(), weeklyReset: D3(), credits: 0 }
      })
      const obsEnd = resetMs + 95_000
      await sleep(Math.max(1000, obsEnd - Date.now()))

      const failTs = collapseTimestamps(
        inst
          .glog()
          .filter((e) => e.at >= limitAt && e.codexManagedHomeFail === 'codex-switch')
          .map((e) => e.at),
        1200
      )
      const triesBeforeResetAfterTry1 = failTs.filter((t) => t > try1Ev.at + 2000 && t < resetMs - 500)
      const atOrAfterReset = failTs.filter((t) => t >= resetMs - 500)
      const resetTry = atOrAfterReset[0] ?? null
      const nextTryAfterReset = atOrAfterReset[1] ?? null
      const triesWithin55sAfterResetTry = resetTry ? atOrAfterReset.filter((t) => t > resetTry + 1200 && t < resetTry + 55_000).length : null

      results.cases.codex_c = {
        resetOffsetSec,
        totalTries: failTs.length,
        tryTimestampsFromTry1Sec: failTs.map((t) => Number(((t - try1Ev.at) / 1000).toFixed(1))),
        tryTimestampsFromResetSec: failTs.map((t) => Number(((t - resetMs) / 1000).toFixed(1))),
        triesBeforeResetAfterTry1: triesBeforeResetAfterTry1.length,
        resetTrySecFromReset: resetTry ? Number(((resetTry - resetMs) / 1000).toFixed(1)) : null,
        triesWithin55sAfterResetTry,
        postResetGapSec: resetTry && nextTryAfterReset ? Number(((nextTryAfterReset - resetTry) / 1000).toFixed(1)) : null,
        usageRequests: inst.usageReqs('codex', mStart).length,
        activeCodex: (await inst.switchState()).activeCodex
      }
      log({ RESULT: 'codex_c', ...results.cases.codex_c })
    } finally {
      results.cases.codex_c_iso = await inst.shutdown()
    }
  }

  // =========================================================================
  // Case c (Claude): B reset ~30s away + selected-host locked FileShare.Read -> wakes at reset -> fails -> 60s pause holds
  // =========================================================================
  {
    const inst = await openInstance('claude-c', 3)
    try {
      const cleo = await inst.createBot('Cleo', 'claude')
      const ptrPath = path.join(inst.h, 'data', 'claude-profiles', 'selected-host')
      await until(() => fs.existsSync(ptrPath) && fs.readFileSync(ptrPath, 'utf8').includes('qa-claude-a'), 15000, 150, 'selected-host')
      await inst.lockFile(ptrPath, 'Read', 'claude-c-ptr')

      const RShort = sec() + 42
      const R5 = H5()
      const mUsage = inst.srv().length
      inst.ctl((k) => {
        k.usage.claude.a = { session: 100, weekly: 10, sessionReset: R5, weeklyReset: D3() }
        k.usage.claude.b = { session: 100, weekly: 10, sessionReset: RShort, weeklyReset: D3() }
      })
      await inst.refresh(true)
      await until(() => inst.usageReqs('claude', mUsage).some((e) => e.account === 'b' && e.session === 100), 20000, 150, 'claude B spent usage read')
      const mStart = inst.srv().length
      const limitAt = await inst.triggerLimit(cleo, 'cc_cl', 'limit-300', R5)
      const resetMs = RShort * 1000
      const resetOffsetSec = Number(((resetMs - limitAt) / 1000).toFixed(1))
      log({ case: 'claude-c', limitAtRelMs: limitAt - T00, resetOffsetSec })

      // Wait until reset passes, then flip mock B usage to 10% so reset retry picks B and hits EPERM on selected-host.
      await sleep(Math.max(0, resetMs - Date.now() + 200))
      const ptrBeforeReset = collapseTimestamps(
        inst
          .glog()
          .filter((e) => e.at >= limitAt && e.at < resetMs && e.claudePointerWriteTry)
          .map((e) => e.at),
        1000
      ).length
      inst.ctl((k) => {
        k.usage.claude.b = { session: 10, weekly: 10, sessionReset: H5(), weeklyReset: D3() }
      })

      const obsEnd = resetMs + 95_000
      await sleep(Math.max(1000, obsEnd - Date.now()))
      const tries = collapseTimestamps(
        inst
          .glog()
          .filter((e) => e.at >= limitAt && e.claudePointerWriteTry)
          .map((e) => e.at),
        1000
      )
      const atOrAfterReset = tries.filter((t) => t >= resetMs - 500)
      const resetTry = atOrAfterReset[0] ?? null
      const nextTryAfterReset = atOrAfterReset[1] ?? null
      const triesWithin55sAfterResetTry = resetTry ? atOrAfterReset.filter((t) => t > resetTry + 1200 && t < resetTry + 55_000).length : null

      results.cases.claude_c = {
        resetOffsetSec,
        pointerTriesBeforeReset: ptrBeforeReset,
        totalPointerTries: tries.length,
        tryTimestampsFromLimitSec: tries.map((t) => Number(((t - limitAt) / 1000).toFixed(1))),
        tryTimestampsFromResetSec: tries.map((t) => Number(((t - resetMs) / 1000).toFixed(1))),
        resetTrySecFromReset: resetTry ? Number(((resetTry - resetMs) / 1000).toFixed(1)) : null,
        triesWithin55sAfterResetTry,
        postResetGapSec: resetTry && nextTryAfterReset ? Number(((nextTryAfterReset - resetTry) / 1000).toFixed(1)) : null,
        usageRequests: inst.usageReqs('claude', mStart).length,
        activeClaude: (await inst.switchState()).activeClaude
      }
      log({ RESULT: 'claude_c', ...results.cases.claude_c })
    } finally {
      results.cases.claude_c_iso = await inst.shutdown()
    }
  }
}

if (part === 'cd' || part === 'd') {
  // =========================================================================
  // Case d1 (Codex): no fault -> normal switch of chat, then terminal (fresh instance)
  // =========================================================================
  {
    const inst = await openInstance('codex-d', 4)
    try {
      await inst.refresh(true)
      await sleep(1200)
      const wtId = await inst.ensureRepo()
      const R5 = H5()

      const ada = await inst.createBot('Ada', 'codex')
      inst.ctl((k) => {
        k.usage.codex.a = { session: 100, weekly: 10, sessionReset: R5, weeklyReset: D3(), credits: 0 }
        k.usage.codex.b = { session: 10, weekly: 10, sessionReset: R5, weeklyReset: D3(), credits: 0 }
        k.chats.d_cxc = { byAccount: { a: { mode: 'limit-300', reset: R5 }, b: { mode: 'ok' } } }
      })
      const tCx = Date.now()
      const mCx = inst.srv().length
      await inst.openChat('Ada', ada.sid)
      await inst.say('Finish codex chat [k:d_cxc]')
      const cxChatLimit = await until(
        () => inst.turns('d_cxc', mCx).find((e) => e.turn === 'codex' && e.account === 'a' && e.mode === 'limit-300'),
        45000,
        150,
        'codex d chat 429 on A'
      )
      const cxChatB = await until(
        () => inst.turns('d_cxc', mCx).find((e) => e.turn === 'codex' && e.account === 'b' && e.mode === 'ok'),
        80000,
        250,
        'codex d chat switch to B'
      ).catch(() => null)
      await sleep(8000)
      const cxChatState = await inst.switchState()
      const cxChatUsage = inst.usageReqs('codex', mCx).length
      const cxSaved = readSavedSqlite(inst.h, ada.sid)?.rows ?? null

      // Reset A to room, pick A manually, start Codex terminal on A, hit limit on A -> switches to B.
      inst.ctl((k) => {
        k.usage.codex.a = { session: 10, weekly: 10, sessionReset: H5(), weeklyReset: D3(), credits: 0 }
        k.usage.codex.b = { session: 10, weekly: 10, sessionReset: H5(), weeklyReset: D3(), credits: 0 }
        k.chats.d_cxt = { byAccount: { a: { mode: 'ok' }, b: { mode: 'ok' } } }
      })
      await inst.run(`window.api.codexAccounts.select({accountId:'fake-acct-a',runtime:'host',wslDistro:null})`)
      await inst.refresh(true)
      await sleep(1500)
      const mTermInit = inst.srv().length
      const termRes = await inst.rpc('terminal.createAgentSession', {
        clientOperationId: opId(),
        worktree: 'id:' + wtId,
        agent: 'codex',
        viewMode: 'terminal',
        presentation: 'background',
        prompt: 'Start codex terminal task [k:d_cxt]',
        promptDelivery: 'auto-submit'
      })
      const hTerm = termRes.terminal?.handle ?? termRes.handle
      await until(
        () => inst.turns('d_cxt', mTermInit).some((e) => e.turn === 'codex' && e.account === 'a' && e.mode === 'ok'),
        50000,
        200,
        'codex terminal init turn on A'
      )
      await sleep(3000)

      inst.ctl((k) => {
        k.usage.codex.a = { session: 100, weekly: 10, sessionReset: R5, weeklyReset: D3(), credits: 0 }
        k.usage.codex.b = { session: 10, weekly: 10, sessionReset: R5, weeklyReset: D3(), credits: 0 }
        k.chats.d_cxt = { byAccount: { a: { mode: 'limit-300', reset: R5 }, b: { mode: 'ok' } } }
      })
      const mCxt = inst.srv().length
      await inst.rpc('terminal.send', { terminal: hTerm, text: 'Finish codex terminal [k:d_cxt]', enter: true })
      const cxTermLimit = await until(
        () => inst.turns('d_cxt', mCxt).find((e) => e.turn === 'codex' && e.account === 'a' && e.mode === 'limit-300'),
        45000,
        150,
        'codex d terminal 429 on A'
      )
      const cxTermB = await until(
        () => inst.turns('d_cxt', mCxt).find((e) => e.turn === 'codex' && e.account === 'b' && e.mode === 'ok'),
        85000,
        250,
        'codex d terminal switch to B'
      ).catch(() => null)
      await sleep(8000)

      results.cases.codex_d = {
        chatMoved: Boolean(cxChatB),
        chatSec: cxChatB ? Number(((cxChatB.at - cxChatLimit.at) / 1000).toFixed(1)) : null,
        chatBTurns: inst.turns('d_cxc', mCx).filter((e) => e.turn === 'codex' && e.account === 'b' && e.mode === 'ok').length,
        chatActiveAfter: cxChatState.activeCodex,
        chatUsage: cxChatUsage,
        savedRows: cxSaved,
        termMoved: Boolean(cxTermB),
        termSec: cxTermB ? Number(((cxTermB.at - cxTermLimit.at) / 1000).toFixed(1)) : null,
        termBTurns: inst.turns('d_cxt', mCxt).filter((e) => e.turn === 'codex' && e.account === 'b' && e.mode === 'ok').length,
        termActiveAfter: (await inst.switchState()).activeCodex,
        termUsage: inst.usageReqs('codex', mCxt).length
      }
      log({ RESULT: 'codex_d', ...results.cases.codex_d })
    } finally {
      results.cases.codex_d_iso = await inst.shutdown()
    }
  }

  // =========================================================================
  // Case d2 (Claude): no fault -> normal switch of chat, then terminal (fresh instance)
  // =========================================================================
  {
    const inst = await openInstance('claude-d', 5)
    try {
      await inst.refresh(true)
      await sleep(1200)
      const wtId = await inst.ensureRepo()
      const R5 = H5()

      const cleo = await inst.createBot('Cleo', 'claude')
      inst.ctl((k) => {
        k.usage.claude.a = { session: 100, weekly: 10, sessionReset: R5, weeklyReset: D3() }
        k.usage.claude.b = { session: 10, weekly: 10, sessionReset: R5, weeklyReset: D3() }
        k.chats.d_clc = { byAccount: { a: { mode: 'limit-300', reset: R5 }, b: { mode: 'ok' } } }
      })
      const mCl = inst.srv().length
      await inst.openChat('Cleo', cleo.sid)
      await inst.say('Finish claude chat [k:d_clc]')
      const clChatLimit = await until(
        () => inst.turns('d_clc', mCl).find((e) => e.turn === 'claude' && e.account === 'a' && e.mode === 'limit-300'),
        45000,
        150,
        'claude d chat 429 on A'
      )
      const clChatB = await until(
        () => inst.turns('d_clc', mCl).find((e) => e.turn === 'claude' && e.account === 'b' && e.mode === 'ok'),
        80000,
        250,
        'claude d chat switch to B'
      ).catch(() => null)
      await sleep(8000)
      const clChatState = await inst.switchState()
      const clChatUsage = inst.usageReqs('claude', mCl).length
      const clSaved = readSavedSqlite(inst.h, cleo.sid)?.rows ?? null

      // Reset A to room, pick A manually, start Claude terminal on A, hit limit on A -> switches to B.
      inst.ctl((k) => {
        k.usage.claude.a = { session: 10, weekly: 10, sessionReset: H5(), weeklyReset: D3() }
        k.usage.claude.b = { session: 10, weekly: 10, sessionReset: H5(), weeklyReset: D3() }
        k.chats.d_clt = { byAccount: { a: { mode: 'ok' }, b: { mode: 'ok' } } }
      })
      await inst.run(`window.api.claudeAccounts.select({accountId:'qa-claude-a',runtime:'host',wslDistro:null})`)
      await inst.refresh(true)
      await sleep(1500)
      const mCltInit = inst.srv().length
      const clLaunch = await inst.rpc('agent.launch', {
        agent: 'claude',
        surface: 'terminal',
        target: { kind: 'existing', worktree: 'id:' + wtId },
        prompt: { text: 'Start claude terminal task [k:d_clt]', delivery: 'submit' }
      })
      const clHandle = clLaunch?.outcome?.handle
      if (!clHandle) throw new Error('missing claude terminal handle')
      let gotInit = await until(
        () => inst.turns('d_clt', mCltInit).some((e) => e.turn === 'claude' && e.account === 'a' && e.mode === 'ok'),
        15000,
        200
      ).catch(() => false)
      if (!gotInit) {
        await inst.rpc('terminal.send', { terminal: clHandle, enter: true }).catch(() => {})
        await sleep(3000)
        if (!inst.turns('d_clt', mCltInit).some((e) => e.turn === 'claude')) {
          await inst.rpc('terminal.send', { terminal: clHandle, text: 'Start claude terminal task [k:d_clt]', enter: true, agentPrompt: true }).catch(() => {})
        }
        gotInit = await until(
          () => inst.turns('d_clt', mCltInit).some((e) => e.turn === 'claude' && e.account === 'a' && e.mode === 'ok'),
          35000,
          250
        ).catch(() => false)
      }
      if (!gotInit) throw new Error('claude terminal did not complete initial turn on A')
      await sleep(3500)
      inst.ctl((k) => {
        k.usage.claude.a = { session: 100, weekly: 10, sessionReset: R5, weeklyReset: D3() }
        k.chats.d_clt = { byAccount: { a: { mode: 'limit-300', reset: R5 }, b: { mode: 'ok' } } }
      })
      const mClt = inst.srv().length
      await inst.rpc('terminal.send', { terminal: clHandle, text: 'Continue claude terminal [k:d_clt]', enter: true, agentPrompt: true })
      const clTermLimit = await until(
        () => inst.turns('d_clt', mClt).find((e) => e.turn === 'claude' && e.account === 'a' && e.mode === 'limit-300'),
        45000,
        150,
        'claude d terminal 429 on A'
      )
      const clTermB = await until(
        () => inst.turns('d_clt', mClt).find((e) => e.turn === 'claude' && e.account === 'b' && e.mode === 'ok'),
        85000,
        250,
        'claude d terminal switch to B'
      ).catch(() => null)
      await sleep(8000)

      results.cases.claude_d = {
        chatMoved: Boolean(clChatB),
        chatSec: clChatB ? Number(((clChatB.at - clChatLimit.at) / 1000).toFixed(1)) : null,
        chatBTurns: inst.turns('d_clc', mCl).filter((e) => e.turn === 'claude' && e.account === 'b' && e.mode === 'ok').length,
        chatActiveAfter: clChatState.activeClaude,
        chatUsage: clChatUsage,
        savedRows: clSaved,
        termMoved: Boolean(clTermB),
        termSec: clTermB ? Number(((clTermB.at - clTermLimit.at) / 1000).toFixed(1)) : null,
        termBTurns: inst.turns('d_clt', mClt).filter((e) => e.turn === 'claude' && e.account === 'b' && e.mode === 'ok').length,
        termActiveAfter: (await inst.switchState()).activeClaude,
        termUsage: inst.usageReqs('claude', mClt).length
      }
      log({ RESULT: 'claude_d', ...results.cases.claude_d })
    } finally {
      results.cases.claude_d_iso = await inst.shutdown()
    }
  }
}

fs.writeFileSync(path.join(outDir, `summary-cc-${version}-${part}.json`), J(results, null, 2))
log({ DONE: true, version, part })
