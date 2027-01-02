// Stand-in Antigravity CLI for hosted Windows QA: speaks --version, usage JSON, and ACP JSON-RPC.
// Reads the live account directly from real Windows Credential Manager via cred.exe and calls the local loopback mock.
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'

const args = process.argv.slice(2)
if (args.includes('--version') || args.includes('-v')) {
  process.stdout.write('1.6.5\n')
  process.exit(0)
}

function argValue(flag) {
  const eq = args.find((a) => a.startsWith(`${flag}=`))
  if (eq) return eq.slice(flag.length + 1)
  const idx = args.indexOf(flag)
  return idx !== -1 ? args[idx + 1] : undefined
}

const HOME = process.env.USERPROFILE || process.env.HOME || ''
const cliDir = join(HOME, '.gemini', 'antigravity-cli')
const agyDir = process.env.QA_AGY_DIR || dirname(process.argv[1])
const credExe = join(agyDir, 'cred.exe')
const mockPort = Number(process.env.QA_MOCK_PORT || '0')
const logPath = process.env.QA_AGY_LOG || join(cliDir, 'agy-events.jsonl')
const geminiDir = argValue('--gemini-dir') || join(HOME, '.gemini')
const appDataArg = argValue('--app-data-dir')
const appDataDir = appDataArg
  ? /^[A-Za-z]:[\\/]|^\\\\/.test(appDataArg)
    ? appDataArg
    : resolve(geminiDir, appDataArg)
  : cliDir
const parentPid = Number(process.env.QA_AGY_PID || process.pid)
const runId = `agy-${parentPid}-${randomUUID().slice(0, 8)}`
let seq = 0

function readLiveAccount() {
  try {
    const unified = existsSync(join(HOME, '.gemini', 'antigravity-unified-session'))
    const target = unified ? 'gemini:antigravity-unified' : 'gemini:antigravity'
    const r = spawnSync(credExe, ['read', target], { encoding: 'utf8', windowsHide: true, timeout: 5000 })
    if (r.status !== 0 || !r.stdout) {
      return { signedIn: false, acc: 'none', email: null, sub: null, target }
    }
    const raw = JSON.parse(r.stdout)
    const idToken = raw.id_token || raw.token?.id_token
    if (typeof idToken === 'string') {
      const parts = idToken.split('.')
      if (parts.length === 3) {
        const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
        const sub = typeof claims.sub === 'string' ? claims.sub : null
        const email = typeof claims.email === 'string' ? claims.email : null
        const acc = sub === 'sub-a' || email === 'ada@example.test' ? 'A'
          : sub === 'sub-b' || email === 'ben@example.test' ? 'B'
          : sub || 'unknown'
        return { signedIn: true, acc, email, sub, target }
      }
    }
    return { signedIn: false, acc: 'invalid', email: null, sub: null, target }
  } catch (e) {
    return { signedIn: false, acc: 'error', email: null, sub: null, error: String(e) }
  }
}

const startup = readLiveAccount()

function logEvent(event, extra = {}) {
  try {
    mkdirSync(dirname(logPath), { recursive: true })
    const live = readLiveAccount()
    appendFileSync(
      logPath,
      JSON.stringify({
        at: Date.now(),
        id: `${runId}#${++seq}`,
        pid: parentPid,
        startupAcc: startup.acc,
        liveAcc: live.acc,
        event,
        ...extra
      }) + '\n'
    )
  } catch {}
}

logEvent('start', { args, cwd: process.cwd(), startupEmail: startup.email })
process.on('exit', (code) => logEvent('exit', { code }))

const MODEL_NAMES = {
  'gemini-3.1-pro': 'Gemini 3.1 Pro',
  'gemini-3-flash': 'Gemini 3 Flash',
  'claude-sonnet-4-6': 'Claude Sonnet 4.6'
}
const DEFAULT_MODELS = ['gemini-3.1-pro', 'gemini-3-flash', 'claude-sonnet-4-6']

function makeModelPayload(availableIds, currentId) {
  return {
    models: {
      availableModels: availableIds.map((id) => ({ modelId: id, name: MODEL_NAMES[id] || id })),
      currentModelId: currentId
    },
    configOptions: [
      {
        id: 'mode',
        category: 'mode',
        name: 'Permission mode',
        type: 'select',
        currentValue: 'default',
        options: [{ value: 'default', name: 'Default' }]
      },
      {
        id: 'model',
        category: 'model',
        name: 'Model',
        type: 'select',
        currentValue: currentId,
        options: availableIds.map((id) => ({ value: id, name: MODEL_NAMES[id] || id }))
      }
    ]
  }
}

// 1. Usage mode: `agy usage --output-format json` or `agy -p /usage`
if (args[0] === 'usage' || args.includes('/usage')) {
  const live = readLiveAccount()
  if (!live.signedIn) {
    logEvent('usage_signed_out')
    process.stderr.write('Authentication required. Please sign in.\n')
    process.exit(1)
  }
  const resp = await fetch(
    `http://127.0.0.1:${mockPort}/agy/usage?acc=${encodeURIComponent(live.acc)}&email=${encodeURIComponent(live.email || '')}`,
    { signal: AbortSignal.timeout(10000) }
  )
  const data = await resp.json()
  logEvent('usage', { acc: live.acc, data })
  process.stdout.write(
    JSON.stringify({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini',
              buckets: [
                {
                  id: 'gemini-5h',
                  name: '5h',
                  window: '5h',
                  remaining_fraction: data.gemini5h,
                  reset_time: data.resetIso
                },
                {
                  id: 'gemini-weekly',
                  name: 'Weekly',
                  window: 'weekly',
                  remaining_fraction: data.geminiWeekly,
                  reset_time: data.weeklyResetIso
                }
              ]
            },
            {
              name: 'Claude / GPT',
              buckets: [
                {
                  id: '3p-5h',
                  name: '5h',
                  window: '5h',
                  remaining_fraction: data.tp5h,
                  reset_time: data.tpResetIso || data.resetIso
                },
                {
                  id: '3p-weekly',
                  name: 'Weekly',
                  window: 'weekly',
                  remaining_fraction: data.tpWeekly,
                  reset_time: data.weeklyResetIso
                }
              ]
            }
          ]
        }
      }
    }) + '\n'
  )
  process.exit(0)
}

// 2. ACP JSON-RPC server mode
if (args.includes('acp')) {
  const sessions = new Map()
  const send = (frame) => process.stdout.write(JSON.stringify(frame) + '\n')
  const reply = (id, result) => send({ jsonrpc: '2.0', id, result })
  const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } })
  const notify = (method, params) => send({ jsonrpc: '2.0', method, params })

  function extractPromptText(params) {
    const p = params?.prompt
    if (typeof p === 'string') return p
    if (Array.isArray(p)) {
      return p
        .map((part) => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : ''))
        .filter(Boolean)
        .join('\n')
    }
    return ''
  }

  function writeTranscriptTurn(sessionId, userText, assistantText, model) {
    const st = sessions.get(sessionId) || { stepIndex: 0 }
    const uStep = st.stepIndex++
    const mStep = st.stepIndex++
    const nowIso = new Date().toISOString()
    const lines = [
      JSON.stringify({
        step_index: uStep,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        content: `<USER_REQUEST>\n${userText}\n</USER_REQUEST>`,
        created_at: nowIso
      }),
      JSON.stringify({
        step_index: mStep,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        content: assistantText,
        model,
        created_at: nowIso
      })
    ]
    for (const dir of new Set([appDataDir, cliDir])) {
      try {
        const logsDir = join(dir, 'brain', sessionId, '.system_generated', 'logs')
        mkdirSync(logsDir, { recursive: true })
        appendFileSync(join(logsDir, 'transcript.jsonl'), lines.join('\n') + '\n')
        const convDir = join(dir, 'conversations')
        mkdirSync(convDir, { recursive: true })
        const dbPath = join(convDir, `${sessionId}.db`)
        if (!existsSync(dbPath)) writeFileSync(dbPath, '')
      } catch {}
    }
  }

  createInterface({ input: process.stdin }).on('line', async (raw) => {
    const line = raw.trim()
    if (!line) return
    let frame
    try {
      frame = JSON.parse(line)
    } catch {
      return
    }
    const { id, method, params } = frame
    if (!method) return

    if (method === 'initialize') {
      logEvent('initialize')
      reply(id, {
        protocolVersion: 1,
        agentInfo: { name: 'Antigravity ACP Server', version: '1.6.5' },
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: { resume: {}, list: {} },
          _meta: { antigravity: { systemPrompt: { append: true } } }
        }
      })
      return
    }
    if (method === 'session/list') {
      const live = readLiveAccount()
      logEvent('session/list', { signedIn: live.signedIn })
      if (!live.signedIn) {
        fail(id, -32000, 'Authentication required')
        return
      }
      reply(id, { sessions: [] })
      return
    }
    if (method === 'session/new') {
      const sessionId = `syn-${startup.acc}-${randomUUID().slice(0, 8)}`
      const current = DEFAULT_MODELS[0]
      sessions.set(sessionId, { model: current, stepIndex: 0, turns: 0 })
      logEvent('session/new', { sessionId, current })
      reply(id, { sessionId, ...makeModelPayload(DEFAULT_MODELS, current) })
      return
    }
    if (method === 'session/resume' || method === 'session/load') {
      const sessionId = params?.sessionId || `syn-${startup.acc}-${randomUUID().slice(0, 8)}`
      const current = sessions.get(sessionId)?.model || DEFAULT_MODELS[0]
      if (!sessions.has(sessionId)) sessions.set(sessionId, { model: current, stepIndex: 0, turns: 0 })
      logEvent(method, { sessionId, current })
      reply(id, makeModelPayload(DEFAULT_MODELS, current))
      return
    }
    if (method === 'session/set_model' || method === 'session/set_config_option') {
      const sessionId = params?.sessionId
      const configId = method === 'session/set_config_option' ? params?.configId : 'model'
      const value = method === 'session/set_config_option' ? params?.value : params?.modelId
      const st = sessions.get(sessionId)
      if (st && configId === 'model' && value) st.model = value
      const current = st?.model || value || DEFAULT_MODELS[0]
      const payload = makeModelPayload(DEFAULT_MODELS, current)
      logEvent(method, { sessionId, configId, value })
      reply(id, method === 'session/set_config_option' ? { configOptions: payload.configOptions } : {})
      return
    }
    if (method === 'session/prompt') {
      const sessionId = params?.sessionId
      const st = sessions.get(sessionId) || { model: DEFAULT_MODELS[0], stepIndex: 0, turns: 0 }
      st.turns += 1
      sessions.set(sessionId, st)
      const promptText = extractPromptText(params)
      const live = readLiveAccount()
      const resp = await fetch(`http://127.0.0.1:${mockPort}/agy/turn`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          acc: startup.acc,
          liveAcc: live.acc,
          sessionId,
          model: st.model,
          turn: st.turns,
          promptText
        }),
        signal: AbortSignal.timeout(15000)
      })
      const decision = await resp.json()
      logEvent('session/prompt', {
        sessionId,
        model: st.model,
        turn: st.turns,
        limit: Boolean(decision.limit),
        promptPreview: promptText.slice(0, 180)
      })
      if (decision.limit) {
        const notice = `\n\u26a0 Individual quota reached. Resets in ${decision.resetIn || '4h0m0s'}.\n`
        writeTranscriptTurn(sessionId, promptText, notice, st.model)
        notify('session/update', {
          sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            messageId: `step-${st.stepIndex + 1}`,
            content: { type: 'text', text: notice }
          }
        })
        reply(id, { stopReason: 'end_turn' })
        return
      }
      const replyText = decision.text || `Standin reply from ${startup.acc} (${sessionId}).`
      writeTranscriptTurn(sessionId, promptText, replyText, st.model)
      notify('session/update', {
        sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          messageId: `step-${st.stepIndex + 1}`,
          content: { type: 'text', text: replyText }
        }
      })
      reply(id, { stopReason: 'end_turn' })
      return
    }
    if (method === 'session/cancel' || method === 'session/close') {
      logEvent(method, { sessionId: params?.sessionId })
      if (id !== undefined) reply(id, {})
      return
    }
    logEvent('unknown_method', { method })
    if (id !== undefined) fail(id, -32601, `Method not found: ${method}`)
  })
  process.stdin.on('end', () => {
    logEvent('stdin_end')
    process.exit(0)
  })
} else {
  // Fallback for any print-mode helper invocation
  logEvent('other_invocation', { args })
  if (args.includes('--output-format') && args.includes('json')) {
    process.stdout.write(JSON.stringify({ status: 'SUCCESS', response: 'Fern' }) + '\n')
  } else {
    process.stdout.write('Fern\n')
  }
  process.exit(0)
}
