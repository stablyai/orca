#!/usr/bin/env node
// Cross-platform stand-in for `agy` (Linux, macOS, Windows, WSL).
// Prepared with accounts A, B and C so both desktop telemetry check (suspension telemetry) and the
// follow-up check (suspended account not picked again) can run against this stand-in.
// Supports:
//  1) `--version` / `-v`
//  2) `usage --output-format json` / `/usage`
//  3) `acp` (ACP JSON-RPC 2.0 over stdio for native chat)
//  4) interactive terminal mode (PTY composer + Orca antigravity hook on POSIX & Windows)
//  5) `login` hold mode

import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'

const argv = process.argv.slice(2)

function opt(names) {
  for (const n of names) {
    const eq = argv.find((a) => a.startsWith(`${n}=`))
    if (eq !== undefined) return eq.slice(n.length + 1)
    const i = argv.indexOf(n)
    if (i >= 0 && i + 1 < argv.length) return argv[i + 1]
  }
  return undefined
}

const isWin = process.platform === 'win32'
const homeDir = process.env.HOME || process.env.USERPROFILE || os.homedir()
const geminiDir = opt(['--gemini-dir', '--gemini_dir']) || path.join(homeDir, '.gemini')
const appDataDir = opt(['--app-data-dir', '--app_data_dir']) || 'antigravity-cli'
const storeDir = path.join(geminiDir, appDataDir)

const runDir = process.env.QA_AGY_RUN_DIR || path.resolve(path.dirname(process.execPath), '..')
const logPath = process.env.QA_AGY_LOG || path.join(runDir, 'agy-events.jsonl')
const scenarioPath = process.env.QA_AGY_SCENARIO || path.join(runDir, 'agy-scenario.json')
const seqPath = path.join(runDir, '.agy-seq')

function nextSeq(prefix) {
  let n = 1
  try {
    fs.mkdirSync(path.dirname(seqPath), { recursive: true })
    const fd = fs.openSync(seqPath, 'a+')
    try {
      const raw = fs.readFileSync(fd, 'utf8').trim()
      const lines = raw ? raw.split('\n').length : 0
      n = lines + 1
      fs.writeSync(fd, '1\n')
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    n = Math.floor(Math.random() * 1e6)
  }
  return `${prefix}-${n}`
}

const procId = nextSeq('agy')
let startupAccount = null

function readAccountFromDisk() {
  try {
    const tokenPath = path.join(storeDir, 'antigravity-oauth-token')
    if (!fs.existsSync(tokenPath)) return { tag: 'none', accessToken: null, email: null }
    const parsed = JSON.parse(fs.readFileSync(tokenPath, 'utf8'))
    const at = parsed?.token?.access_token || ''
    let tag = 'unknown'
    if (at.includes('acct-a') || at === 'at-a') tag = 'A'
    else if (at.includes('acct-b') || at === 'at-b') tag = 'B'
    else if (at.includes('acct-c') || at === 'at-c') tag = 'C'
    return { tag, accessToken: at, email: parsed?.email || null }
  } catch {
    return { tag: 'error', accessToken: null, email: null }
  }
}

function readAccount() {
  if (!startupAccount) startupAccount = readAccountFromDisk()
  return startupAccount
}

function readScenario() {
  try {
    if (fs.existsSync(scenarioPath)) {
      return JSON.parse(fs.readFileSync(scenarioPath, 'utf8'))
    }
  } catch {}
  return {}
}

function logEvent(event, extra = {}) {
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true })
    const acct = readAccount()
    const entry = {
      t: Date.now(),
      id: procId,
      pid: process.pid,
      platform: process.platform,
      account: acct.tag,
      event,
      ...extra
    }
    fs.appendFileSync(logPath, `${JSON.stringify(entry)}\n`)
  } catch {}
}

const MODEL_GEM = { modelId: 'gemini-3-pro-m', name: 'Gemini 3 Pro M' }
const MODEL_3P = { modelId: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' }

function modelQuotaGroup(modelId) {
  const m = String(modelId || '').trim()
  if (/^(?:anthropic\/|openai\/)?(?:claude-|gpt-|o[134](?:-|$))/i.test(m)) return '3p'
  return 'gemini'
}

function defaultAccountConfig() {
  return {
    models: [MODEL_GEM, MODEL_3P],
    currentModelId: MODEL_GEM.modelId
  }
}

function accountConfig(tag) {
  const sc = readScenario()
  const cfg = sc.accounts?.[tag]
  return { ...defaultAccountConfig(), ...(cfg || {}) }
}

function formatResetSpec(cfg) {
  if (typeof cfg.limitResetTargetMs === 'number' && Number.isFinite(cfg.limitResetTargetMs)) {
    const secs = Math.max(2, Math.floor((cfg.limitResetTargetMs - Date.now()) / 1000))
    return `${secs}s`
  }
  return cfg.limitResetText || '4h0m0s'
}

function shouldHitLimit(cfg, promptText, modelId) {
  const grp = modelQuotaGroup(modelId)
  if (Array.isArray(cfg.limitGroups) && !cfg.limitGroups.includes(grp)) {
    return false
  }
  if (cfg.limitAlways) return true
  if (typeof cfg.limitOnToken === 'string' && promptText.includes(cfg.limitOnToken)) return true
  if (Array.isArray(cfg.limitOnToken) && cfg.limitOnToken.some((tok) => promptText.includes(tok))) {
    return true
  }
  if (cfg.limitOnTrigger && promptText.includes('TRIGGER_LIMIT')) return true
  return false
}

function classifyTurnBehavior(cfg, promptText, modelId) {
  if (promptText.includes('PLAIN_403_THEN_TOS_RPC')) {
    return {
      kind: 'warn_then_rpc_error',
      label: 'plain_403_then_tos_rpc',
      warnNotice: '⚠ PERMISSION_DENIED (code 403): Forbidden',
      code: -32603,
      message: 'Internal error',
      data: {
        details:
          'Cloud Code Assist API error (403): {"error":{"code":403,"message":"Forbidden","status":"PERMISSION_DENIED","details":[{"reason":"TOS_VIOLATION"}]}}'
      },
      notice: '⚠ PERMISSION_DENIED (code 403): Forbidden'
    }
  }
  if (cfg.suspendAlways || promptText.includes('SUSPEND_403_WARN')) {
    return {
      kind: 'notice_error',
      label: 'suspend_403_warn',
      notice:
        '⚠ PERMISSION_DENIED (code 403): Antigravity has been disabled in this account for violation of Terms of Service.'
    }
  }
  if (cfg.suspendRpcAlways || promptText.includes('SUSPEND_403_RPC')) {
    return {
      kind: 'rpc_error',
      label: 'suspend_403_rpc',
      code: -32603,
      message: 'Internal error',
      data: {
        details:
          'Cloud Code Assist API error (403): {"error":{"code":403,"message":"Forbidden","status":"PERMISSION_DENIED","details":[{"reason":"TOS_VIOLATION"}]}}'
      },
      notice:
        '⚠ PERMISSION_DENIED (code 403): Antigravity has been disabled in this account for violation of Terms of Service.'
    }
  }
  if (promptText.includes('ORDINARY_403')) {
    return {
      kind: 'notice_error',
      label: 'ordinary_403',
      notice: '⚠ PERMISSION_DENIED (code 403): Caller does not have permission'
    }
  }
  if (promptText.includes('MISSING_PLAN')) {
    return {
      kind: 'notice_error',
      label: 'missing_plan',
      notice: '⚠ failed to construct executor: plan model not specified; you must specify a valid model'
    }
  }
  if (promptText.includes('QUOTA_EXHAUSTED_429')) {
    return {
      kind: 'notice_error',
      label: 'quota_exhausted_429',
      notice: '⚠ RESOURCE_EXHAUSTED (code 429): You have exhausted your capacity on this model.'
    }
  }
  if (promptText.includes('QUOTA_LIMIT_NOTICE') || shouldHitLimit(cfg, promptText, modelId)) {
    const resetSpec = formatResetSpec(cfg)
    const notice =
      modelQuotaGroup(modelId) === '3p'
        ? `⚠ Third-party quota reached. Please upgrade your subscription to increase your limits. Resets in ${resetSpec}.`
        : `⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in ${resetSpec}.`
    return { kind: 'quota_limit', label: 'quota_limit', notice }
  }
  if (promptText.includes('NORMAL_REPLY_WITH_SENTENCE')) {
    return {
      kind: 'normal_reply',
      label: 'normal_reply_with_sentence',
      text:
        'Quoted report text for discussion: Antigravity has been disabled in this account for violation of Terms of Service. Everything else is healthy.'
    }
  }
  return { kind: 'healthy_reply', label: 'reply' }
}

function transcriptFilePath(sessionId) {
  return path.join(storeDir, 'brain', sessionId, '.system_generated', 'logs', 'transcript_full.jsonl')
}

function appendTranscriptUserInput(sessionId, cwd, userText, stepIndex) {
  try {
    const logsDir = path.join(storeDir, 'brain', sessionId, '.system_generated', 'logs')
    fs.mkdirSync(logsDir, { recursive: true })
    const userRow = JSON.stringify({
      step_index: stepIndex,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      created_at: new Date().toISOString(),
      content: `<USER_REQUEST>\n${userText}\n</USER_REQUEST>`
    })
    fs.appendFileSync(path.join(logsDir, 'transcript_full.jsonl'), `${userRow}\n`)
    fs.appendFileSync(path.join(logsDir, 'transcript.jsonl'), `${userRow}\n`)
    const histRow = JSON.stringify({
      conversationId: sessionId,
      workspace: cwd,
      display: userText.slice(0, 200),
      timestamp: Date.now()
    })
    fs.appendFileSync(path.join(storeDir, 'history.jsonl'), `${histRow}\n`)
  } catch (err) {
    logEvent('transcript_write_error', { sessionId, error: String(err) })
  }
}

function appendTranscriptAssistant(sessionId, assistantText, stepIndex) {
  try {
    const logsDir = path.join(storeDir, 'brain', sessionId, '.system_generated', 'logs')
    fs.mkdirSync(logsDir, { recursive: true })
    const modelRow = JSON.stringify({
      step_index: stepIndex,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      created_at: new Date().toISOString(),
      content: assistantText
    })
    fs.appendFileSync(path.join(logsDir, 'transcript_full.jsonl'), `${modelRow}\n`)
    fs.appendFileSync(path.join(logsDir, 'transcript.jsonl'), `${modelRow}\n`)
  } catch (err) {
    logEvent('transcript_write_error', { sessionId, error: String(err) })
  }
}

function writeTranscriptTurn(sessionId, cwd, userText, assistantText, stepStart) {
  appendTranscriptUserInput(sessionId, cwd, userText, stepStart)
  appendTranscriptAssistant(sessionId, assistantText, stepStart + 1)
}

logEvent('spawn', { argv })

// 1. Login hold mode
if (argv.includes('login')) {
  logEvent('login_hold', { argv })
  process.stdout.write('Open this URL to sign in: https://accounts.google.com/o/oauth2/v2/auth?state=qa-hold\n')
  const keep = setInterval(() => {}, 60_000)
  process.stdin.resume()
  process.on('SIGTERM', () => {
    clearInterval(keep)
    logEvent('login_hold_sigterm')
    process.exit(0)
  })
  await new Promise(() => {})
}

// 2. Version probe
if (argv.includes('--version') || argv.includes('-v')) {
  logEvent('version', { argv })
  process.stdout.write('1.6.2\n')
  process.exit(0)
}

// 3. Usage probe
if (argv.includes('usage') || argv.includes('/usage')) {
  const acct = readAccount()
  const sc = readScenario()
  const acctCfg = sc.accounts?.[acct.tag] || {}

  if (acctCfg.usageError) {
    logEvent('usage', { argv, error: true })
    process.stderr.write('Failed to fetch usage (simulated error)\n')
    process.exit(1)
  }

  const spent = Boolean(acctCfg.usageSpent)
  const tpSpent = Boolean(acctCfg.tpUsageSpent)
  const defaultRem =
    typeof acctCfg.usageRemainingFraction === 'number'
      ? acctCfg.usageRemainingFraction
      : spent
        ? 0.0
        : 0.85
  const g5h = typeof acctCfg.gemini5hRemaining === 'number' ? acctCfg.gemini5hRemaining : defaultRem
  const gWk =
    typeof acctCfg.geminiWeeklyRemaining === 'number'
      ? acctCfg.geminiWeeklyRemaining
      : spent
        ? 0.0
        : defaultRem
  const tp5h = typeof acctCfg.tp5hRemaining === 'number' ? acctCfg.tp5hRemaining : tpSpent ? 0.0 : 0.85
  const tpWk = typeof acctCfg.tpWeeklyRemaining === 'number' ? acctCfg.tpWeeklyRemaining : tpSpent ? 0.0 : 0.85
  const g5hResetIso = new Date(Date.now() + 5 * 3600 * 1000).toISOString()
  const gWkResetIso =
    typeof acctCfg.limitResetTargetMs === 'number'
      ? new Date(acctCfg.limitResetTargetMs).toISOString()
      : new Date(Date.now() + 96 * 3600 * 1000).toISOString()

  const payload = {
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini',
            buckets: [
              { id: 'gemini-5h', name: '5-hour', window: '5h', remaining_fraction: g5h, reset_time: g5hResetIso },
              { id: 'gemini-weekly', name: 'Weekly', window: 'weekly', remaining_fraction: gWk, reset_time: gWkResetIso }
            ]
          },
          {
            name: 'Third-party',
            buckets: [
              { id: '3p-5h', name: '5-hour', window: '5h', remaining_fraction: tp5h, reset_time: g5hResetIso },
              { id: '3p-weekly', name: 'Weekly', window: 'weekly', remaining_fraction: tpWk, reset_time: gWkResetIso }
            ]
          }
        ]
      }
    }
  }
  logEvent('usage', { argv, g5h, gWk, tp5h, tpWk })
  process.stdout.write(`${JSON.stringify(payload)}\n`)
  process.exit(0)
}

// 4. Interactive terminal mode
if (!argv.includes('acp')) {
  const acct = readAccount()
  const resumedArg = opt(['--conversation', '--resume'])
  let conversationId = resumedArg || crypto.randomUUID()
  const cfgInit = accountConfig(acct.tag)
  let currentModel = opt(['--model', '-m']) || cfgInit.currentModelId || MODEL_GEM.modelId
  const initialPrompt = opt(['--prompt-interactive', '-p', '--prompt'])
  const cwd = process.cwd()
  let stepIndex = resumedArg ? 2 : 0
  let turnCount = 0

  logEvent('terminal/start', {
    argv,
    conversationId,
    model: currentModel,
    resumed: Boolean(resumedArg),
    paneKey: process.env.ORCA_PANE_KEY || null
  })

  function drawIdleComposer() {
    process.stdout.write(
      `\nAntigravity CLI 1.6.2 (Account ${acct.tag}, ${currentModel})\n` +
        `────────────────────────────────────────\n` +
        `> \n` +
        `────────────────────────────────────────\n` +
        `? for shortcuts\n`
    )
  }

  function invokeOrcaHook(eventName, payload) {
    const hooksDir = path.join(homeDir, '.orca', 'agent-hooks')
    const hookScript = isWin
      ? path.join(hooksDir, 'antigravity-hook.cmd')
      : path.join(hooksDir, 'antigravity-hook.sh')
    if (!fs.existsSync(hookScript)) {
      logEvent('terminal/hook_missing', { eventName, hookScript })
      return
    }
    try {
      if (isWin) {
        execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/c', hookScript], {
          input: JSON.stringify(payload),
          env: { ...process.env, ORCA_ANTIGRAVITY_EVENT: eventName },
          stdio: ['pipe', 'ignore', 'ignore'],
          timeout: 10000
        })
      } else {
        execFileSync('/bin/sh', [hookScript], {
          input: JSON.stringify(payload),
          env: { ...process.env, ORCA_ANTIGRAVITY_EVENT: eventName },
          stdio: ['pipe', 'ignore', 'ignore'],
          timeout: 10000
        })
      }
      logEvent('terminal/hook', {
        eventName,
        conversationId,
        model: currentModel,
        terminationReason: payload.terminationReason || null,
        errorPresent: Boolean(payload.error)
      })
    } catch (err) {
      logEvent('terminal/hook_error', { eventName, error: String(err) })
    }
  }

  function cleanTerminalInput(raw) {
    return raw
      .replace(/\x1b\[200~/g, '')
      .replace(/\x1b\[201~/g, '')
      .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
      .replace(/\r/g, '')
      .trim()
  }

  function runTerminalTurn(rawText) {
    const promptText = cleanTerminalInput(rawText)
    if (!promptText) return
    if (promptText === '/exit' || promptText === '/quit') {
      logEvent('terminal/exit_cmd', { conversationId })
      process.exit(0)
    }

    const cfg = accountConfig(acct.tag)
    turnCount += 1
    const behavior = classifyTurnBehavior(cfg, promptText, currentModel)
    const tPath = transcriptFilePath(conversationId)

    appendTranscriptUserInput(conversationId, cwd, promptText, stepIndex)
    stepIndex += 1

    logEvent('terminal/prompt', {
      conversationId,
      model: currentModel,
      turnCount,
      resumed: Boolean(resumedArg),
      promptPreview: promptText.slice(0, 260),
      action: behavior.label
    })

    invokeOrcaHook('PreInvocation', {
      conversationId,
      model: currentModel,
      transcriptPath: tPath,
      lastUserInput: promptText
    })

    setTimeout(() => {
      if (
        behavior.kind === 'notice_error' ||
        behavior.kind === 'rpc_error' ||
        behavior.kind === 'quota_limit'
      ) {
        const notice = behavior.notice
        if (behavior.kind === 'quota_limit') {
          logEvent('refusal', { surface: 'terminal', conversationId, model: currentModel, notice })
        }
        process.stdout.write(`\n${notice}\n`)
        invokeOrcaHook('Stop', {
          conversationId,
          model: currentModel,
          transcriptPath: tPath,
          fullyIdle: true,
          terminationReason: 'ERROR',
          error: notice
        })
        drawIdleComposer()
        return
      }

      const replyText =
        behavior.kind === 'normal_reply'
          ? behavior.text
          : `Terminal completed on Account ${acct.tag} using ${currentModel}.`
      appendTranscriptAssistant(conversationId, replyText, stepIndex)
      stepIndex += 1
      process.stdout.write(`\n${replyText}\n`)
      invokeOrcaHook('Stop', {
        conversationId,
        model: currentModel,
        transcriptPath: tPath,
        fullyIdle: true,
        terminationReason: 'COMPLETED'
      })
      drawIdleComposer()
    }, 180)
  }

  drawIdleComposer()
  logEvent('terminal/ready', { conversationId })

  if (initialPrompt) {
    setTimeout(() => runTerminalTurn(initialPrompt), 400)
  }

  let buf = ''
  let inPaste = false
  let pasteBuf = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => {
    buf += chunk
    while (buf.length > 0) {
      if (inPaste) {
        const endIdx = buf.indexOf('\x1b[201~')
        if (endIdx < 0) {
          pasteBuf += buf
          buf = ''
          break
        }
        pasteBuf += buf.slice(0, endIdx)
        buf = buf.slice(endIdx + 6)
        inPaste = false
        continue
      }
      const startIdx = buf.indexOf('\x1b[200~')
      const nlIdx = buf.search(/[\r\n]/)
      if (startIdx >= 0 && (nlIdx < 0 || startIdx < nlIdx)) {
        pasteBuf += buf.slice(0, startIdx)
        buf = buf.slice(startIdx + 6)
        inPaste = true
        continue
      }
      if (nlIdx < 0) break
      const line = pasteBuf + buf.slice(0, nlIdx)
      pasteBuf = ''
      buf = buf.slice(nlIdx + 1)
      if (line.trim()) runTerminalTurn(line)
    }
  })
  process.stdin.on('end', () => {
    logEvent('terminal/stdin_close', { conversationId })
    process.exit(0)
  })
  process.stdin.resume()
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    try {
      process.on(sig, () => {
        logEvent(`terminal/${sig.toLowerCase()}`, { conversationId })
        process.exit(0)
      })
    } catch {}
  }
  await new Promise(() => {})
}

// 5. ACP mode over stdio
const sessions = new Map()

function buildModeConfigOption(modeValue = 'default') {
  const known = new Set(['default', 'plan', 'bypassPermissions', 'ask', 'auto', modeValue])
  return {
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    type: 'select',
    currentValue: modeValue,
    options: [...known].map((v) => ({ value: v, name: v }))
  }
}

function send(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`)
}
function reply(id, result) {
  send({ jsonrpc: '2.0', id, result })
}
function fail(id, code, message, data) {
  send({ jsonrpc: '2.0', id, error: { code, message, ...(data !== undefined ? { data } : {}) } })
}
function notify(method, params) {
  send({ jsonrpc: '2.0', method, params })
}

const initResult = {
  protocolVersion: 1,
  agentCapabilities: {
    loadSession: true,
    promptCapabilities: {},
    sessionCapabilities: { resume: {}, close: {}, load: {}, list: {}, fork: {} },
    mcpCapabilities: { http: true },
    _meta: { antigravity: { systemPrompt: { append: true } } }
  },
  agentInfo: { name: 'Antigravity ACP Server', version: '1.6.2' },
  authMethods: []
}

logEvent('start', { argv })

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })

rl.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  let msg
  try {
    msg = JSON.parse(trimmed)
  } catch {
    return
  }
  if (msg.id === undefined) return

  const acct = readAccount()
  const cfg = accountConfig(acct.tag)
  const method = msg.method
  const params = msg.params || {}

  if (method === 'initialize') {
    logEvent('initialize', { protocolVersion: params.protocolVersion ?? 1 })
    reply(msg.id, initResult)
    return
  }

  if (method === 'session/list') {
    if (acct.tag === 'none' && !cfg.allowAnonymous) {
      logEvent('session/list', { signedIn: false })
      fail(msg.id, -32000, 'Authentication required')
      return
    }
    const list = []
    for (const [sid, s] of sessions.entries()) {
      list.push({ sessionId: sid, cwd: s.cwd })
    }
    logEvent('session/list', { count: list.length })
    reply(msg.id, { sessions: list })
    return
  }

  if (method === 'session/new') {
    const sid = crypto.randomUUID()
    const models = cfg.models
    const currentModelId = cfg.currentModelId
    sessions.set(sid, {
      cwd: params.cwd || process.cwd(),
      currentModelId,
      mode: 'default',
      turnCount: 0,
      stepIndex: 0
    })
    logEvent('session/new', { sessionId: sid, currentModelId })
    reply(msg.id, {
      sessionId: sid,
      configOptions: [buildModeConfigOption('default')],
      models: { availableModels: models, currentModelId }
    })
    return
  }

  if (method === 'session/load' || method === 'session/resume') {
    const sid = params.sessionId
    const existing = sessions.get(sid)
    const models = cfg.models
    const currentModelId = cfg.currentModelId
    sessions.set(sid, {
      cwd: params.cwd || existing?.cwd || process.cwd(),
      currentModelId,
      mode: existing?.mode || 'default',
      turnCount: existing?.turnCount ?? 1,
      stepIndex: existing?.stepIndex ?? 2
    })
    logEvent(method, { sessionId: sid, currentModelId })
    reply(msg.id, {
      configOptions: [buildModeConfigOption(existing?.mode || 'default')],
      models: { availableModels: models, currentModelId }
    })
    return
  }

  if (method === 'session/set_model') {
    const s = sessions.get(params.sessionId)
    if (s) s.currentModelId = params.modelId
    logEvent('session/set_model', { sessionId: params.sessionId, modelId: params.modelId })
    reply(msg.id, {})
    return
  }

  if (method === 'session/set_config_option') {
    const s = sessions.get(params.sessionId)
    if (s) {
      if (params.configId === 'mode') s.mode = params.value
      if (params.configId === 'model') s.currentModelId = params.value
    }
    reply(msg.id, { configOptions: [buildModeConfigOption(s?.mode || params.value || 'default')] })
    return
  }

  if (method === 'session/prompt') {
    const sid = params.sessionId
    const s = sessions.get(sid) || {
      cwd: process.cwd(),
      currentModelId: cfg.currentModelId,
      turnCount: 0,
      stepIndex: 0
    }
    sessions.set(sid, s)
    const promptBlocks = Array.isArray(params.prompt) ? params.prompt : []
    const promptText = promptBlocks
      .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n')
    s.turnCount += 1

    const behavior = classifyTurnBehavior(cfg, promptText, s.currentModelId)
    logEvent('session/prompt', {
      sessionId: sid,
      model: s.currentModelId,
      turnCount: s.turnCount,
      promptPreview: promptText.slice(0, 260),
      action: behavior.label
    })

    notify('session/update', {
      sessionId: sid,
      update: { sessionUpdate: 'usage_update', used: 10, size: 1048576 }
    })
    notify('session/update', {
      sessionId: sid,
      update: {
        sessionUpdate: 'user_message_chunk',
        content: { type: 'text', text: promptText }
      }
    })

    if (behavior.kind === 'warn_then_rpc_error') {
      notify('session/update', {
        sessionId: sid,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: `\n${behavior.warnNotice}\n` }
        }
      })
      fail(msg.id, behavior.code, behavior.message, behavior.data)
      return
    }

    if (behavior.kind === 'rpc_error') {
      fail(msg.id, behavior.code, behavior.message, behavior.data)
      return
    }

    if (behavior.kind === 'notice_error' || behavior.kind === 'quota_limit') {
      if (behavior.kind === 'quota_limit') {
        logEvent('refusal', { surface: 'chat', sessionId: sid, model: s.currentModelId, notice: behavior.notice })
      }
      notify('session/update', {
        sessionId: sid,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: `\n${behavior.notice}\n` }
        }
      })
      reply(msg.id, { stopReason: 'end_turn' })
      return
    }

    const replyText =
      behavior.kind === 'normal_reply'
        ? behavior.text
        : `Completed on Account ${acct.tag} using ${s.currentModelId}.`
    writeTranscriptTurn(sid, s.cwd, promptText, replyText, s.stepIndex)
    s.stepIndex += 2

    notify('session/update', {
      sessionId: sid,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: replyText }
      }
    })
    notify('session/update', {
      sessionId: sid,
      update: { sessionUpdate: 'usage_update', used: 25, size: 1048576 }
    })
    reply(msg.id, {
      stopReason: 'end_turn',
      usage: {
        inputTokens: 20,
        outputTokens: 12,
        cachedReadTokens: 0,
        cachedWriteTokens: 0,
        thoughtTokens: 0,
        totalTokens: 32
      }
    })
    return
  }

  if (method === 'session/cancel' || method === 'session/close') {
    logEvent(method, { sessionId: params.sessionId })
    reply(msg.id, {})
    return
  }

  logEvent('unknown_method', { method })
  reply(msg.id, {})
})

rl.on('close', () => {
  logEvent('stdin_close')
  process.exit(0)
})
process.on('SIGTERM', () => {
  logEvent('sigterm')
  process.exit(0)
})
