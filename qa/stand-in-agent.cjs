// Model stream-json initialize and short prompt turns without a real Claude CLI; generated wrappers pass the launch log first.
const { execFileSync } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')

const [launchLog, ...args] = process.argv.slice(2)
fs.appendFileSync(launchLog, `${JSON.stringify({ pid: process.pid, args })}\n`)

if (args.includes('--version') || args.includes('-v')) {
  process.stdout.write('2.1.280 (Claude Code)\n')
  process.exit(0)
}

function argValue(name) {
  const joined = args.find((arg) => arg.startsWith(`${name}=`))
  if (joined) {
    return joined.slice(name.length + 1)
  }
  const index = args.indexOf(name)
  return index !== -1 ? args[index + 1] : undefined
}

const sessionId = argValue('--session-id') ?? argValue('--resume') ?? randomUUID()
// QA: Claude-style transcript in CLAUDE_CONFIG_DIR/projects/<cwd>/<session>.jsonl, so resume and rewind have something real to read
const qaP = require('node:path')
const qaCfg = process.env.CLAUDE_CONFIG_DIR || qaP.join(require('node:os').homedir(), '.claude')
const qaDir = qaP.join(qaCfg, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'))
let qaFile = qaP.join(qaDir, `${sessionId}.jsonl`), qaParent = null
const qaSeen = []
setImmediate(() => turnLog(`START config=${process.env.CLAUDE_CONFIG_DIR ?? 'unset'} args=${args.filter((a, i) => /^--(resume|session-id)/.test(a) || /^--(resume|session-id)$/.test(args[i - 1] ?? '')).join(' ')}`))
if (argValue('--session-id')) setImmediate(() => turnLog(`FRESH ${sessionId.slice(0, 8)} remembers=[]`))
const qaResume = argValue('--resume')
if (qaResume) {
  let found = null
  for (const d of [qaDir, ...(fs.existsSync(qaP.join(qaCfg, 'projects')) ? fs.readdirSync(qaP.join(qaCfg, 'projects')).map((n) => qaP.join(qaCfg, 'projects', n)) : [])]) { const f = qaP.join(d, `${qaResume}.jsonl`); if (fs.existsSync(f)) { found = f; break } }
  if (found) { for (const l of fs.readFileSync(found, 'utf8').split('\n')) { try { const r = JSON.parse(l); if (r.type === 'user' && typeof r.message?.content !== 'undefined') qaSeen.push(qaText(r.message)); if (r.uuid) qaParent = r.uuid } catch {} } if (qaResume === sessionId) qaFile = found }
  setImmediate(() => turnLog(`RESUME ${qaResume.slice(0, 8)} file=${found ? qaP.basename(qaP.dirname(found)) : 'MISSING'} remembers=${JSON.stringify(qaSeen)}`))
}
function qaText(m) { const c = m?.content; return (typeof c === 'string' ? c : (c || []).map((b) => b.text || '').join('')).trim().slice(0, 60) }
function qaRow(type, uuid, message) { fs.mkdirSync(qaP.dirname(qaFile), { recursive: true }); fs.appendFileSync(qaFile, JSON.stringify({ parentUuid: qaParent, isSidechain: false, type, message, uuid, timestamp: new Date().toISOString(), userType: 'external', entrypoint: 'cli', cwd: process.cwd(), sessionId, version: '2.1.280', gitBranch: 'main' }) + '\n'); qaParent = uuid }
function qaUser(frame) {
  const t = qaText(frame.message); turnLog(`PROMPT ${t} config=${process.env.CLAUDE_CONFIG_DIR ?? 'unset'}`); qaRow('user', frame.uuid || randomUUID(), frame.message); qaSeen.push(t)
  const m = t.match(/edit-(\w+)/); if (m) { fs.appendFileSync('a.txt', `edited ${m[1]}\n`); fs.writeFileSync(`new-${m[1]}.txt`, `${m[1]}\n`); turnLog(`EDIT ${m[1]} in ${process.cwd()}`) }
}
// QA: while the file no-init exists nothing that names the conversation is sent, so Orca can save no handle
const qaSilent = () => fs.existsSync(require('node:path').join(require('node:path').dirname(launchLog), 'no-init'))
const write = (frame) => { if (qaSilent() && (frame.type !== 'control_response' || fs.existsSync(require('node:path').join(require('node:path').dirname(launchLog), 'no-answer')))) return; process.stdout.write(`${JSON.stringify(frame)}\n`) }
const initializeResponse = {
  commands: [{ name: 'qa-from-agent', description: 'listed by the stand-in agent', argumentHint: '' }],
  models: [{ value: 'default', displayName: 'Default', description: '' }],
  account: {},
  output_style: 'default',
  available_output_styles: ['default']
}

// A prompt containing "slow" runs until it is interrupted; one containing "plugin-ui" first gets the
// frames a plugin's `$.ui.status` and `$.ui.toast` calls produce in stream-json mode; one containing
// "stream-load" streams continuous text deltas and periodic tool steps until interrupted.
const TURN_MS = 500
const SLOW_TURN_MS = 60_000
const STREAM_LOAD_INTERVAL_MS = 200
const STREAM_LOAD_TOOL_EVERY = 25
const STREAM_LOAD_MAX_MS = 600_000
let turnTimer = null
let streamLoadTimer = null
let turnCount = 0

// A prompt containing "long-reply" gets an ~8 KB markdown answer (prose, code blocks, a table), the size of a real turn.
function longReply() {
  turnCount += 1
  const parts = [`## Turn ${String(turnCount)}: what changed\n`]
  for (let block = 0; block < 4; block += 1) {
    parts.push(
      `The handler in step ${String(block + 1)} reads the pending rows, groups them by owner and writes one batch, so a burst of updates costs a single flush instead of one per row. It keeps the last committed fence and drops stale replies.\n`,
      `\`\`\`ts\nexport function flush${String(turnCount)}x${String(block)}(rows: Row[]): Batch {\n  const byOwner = new Map<string, Row[]>()\n  for (const row of rows) {\n    const list = byOwner.get(row.owner) ?? []\n    list.push(row)\n    byOwner.set(row.owner, list)\n  }\n  return { owners: [...byOwner.keys()], size: rows.length, fence: ${String(turnCount * 10 + block)} }\n}\n\`\`\`\n`
    )
  }
  parts.push('| File | Added | Deleted |\n| --- | ---: | ---: |')
  for (let row = 0; row < 12; row += 1) {
    parts.push(
      `| src/area-${String(row)}/flush-${String(turnCount)}.ts | ${String(row * 7 + 3)} | ${String(row * 2)} |`
    )
  }
  const text = parts.join('\n')
  return text.length >= 8_000
    ? text
    : `${text}\n\n${'Checked each owner batch against the fence. '.repeat(Math.ceil((8_000 - text.length) / 44))}`
}

function promptText(message) {
  const content = message?.content
  if (typeof content === 'string') {
    return content
  }
  return Array.isArray(content) ? content.map((part) => part?.text ?? '').join('\n') : ''
}

// Each prompt line `run: <command>` runs in sh, the way an agent's Bash tool would; its output is logged.
function runPromptCommands(text) {
  for (const line of text.split('\n')) {
    if (!line.startsWith('run: ')) {
      continue
    }
    let output
    try {
      output = execFileSync(...(process.platform === 'win32' ? [line.slice(5)] : ['/bin/sh', ['-c', line.slice(5)]]), {
        ...(process.platform === 'win32' ? { shell: true, windowsHide: true } : {}),
        encoding: 'utf8',
        env: process.env
      })
    } catch (error) {
      output = `failed: ${String(error.stderr || error.stdout || error.message)}`
    }
    fs.appendFileSync(launchLog, `${JSON.stringify({ ran: line.slice(5), output })}\n`)
  }
}

function clearActiveTurnTimers() {
  if (turnTimer) {
    clearTimeout(turnTimer)
    turnTimer = null
  }
  if (streamLoadTimer) {
    clearInterval(streamLoadTimer)
    streamLoadTimer = null
  }
}

function startStreamLoadTurn() {
  clearActiveTurnTimers()
  const startedAt = Date.now()
  let step = 0
  let messageId = null
  let openBlockText = ''
  const emitStream = (event) =>
    write({
      type: 'stream_event',
      event,
      session_id: sessionId,
      parent_tool_use_id: null,
      uuid: randomUUID()
    })
  const openMessage = () => {
    messageId = randomUUID()
    openBlockText = ''
    emitStream({
      type: 'message_start',
      message: {
        id: messageId,
        type: 'message',
        role: 'assistant',
        model: 'claude-fake',
        content: []
      }
    })
    emitStream({
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: '' }
    })
  }
  const closeMessage = () => {
    if (!messageId) {
      return
    }
    write({
      type: 'assistant',
      uuid: randomUUID(),
      session_id: sessionId,
      parent_tool_use_id: null,
      message: {
        id: messageId,
        role: 'assistant',
        model: 'claude-fake',
        content: [{ type: 'text', text: openBlockText || 'Streaming update.' }]
      }
    })
    emitStream({ type: 'content_block_stop', index: 0 })
    emitStream({ type: 'message_stop' })
    messageId = null
  }
  openMessage()
  const interval = setInterval(() => {
    if (Date.now() - startedAt >= STREAM_LOAD_MAX_MS) {
      clearInterval(interval)
      if (streamLoadTimer === interval) {
        streamLoadTimer = null
      }
      closeMessage()
      write({
        type: 'result',
        subtype: 'success',
        uuid: randomUUID(),
        session_id: sessionId,
        is_error: false,
        terminal_reason: 'completed',
        result: 'Stream load completed.'
      })
      return
    }
    step += 1
    if (step % STREAM_LOAD_TOOL_EVERY === 0) {
      closeMessage()
      const toolId = `toolu_stream_${String(step)}`
      write({
        type: 'assistant',
        uuid: randomUUID(),
        session_id: sessionId,
        parent_tool_use_id: null,
        message: {
          id: randomUUID(),
          role: 'assistant',
          model: 'claude-fake',
          content: [
            { type: 'tool_use', id: toolId, name: 'Read', input: { file_path: 'README.md' } }
          ]
        }
      })
      write({
        type: 'user',
        uuid: randomUUID(),
        session_id: sessionId,
        parent_tool_use_id: null,
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: toolId,
              content: `step ${String(step)} ok`,
              is_error: false
            }
          ]
        }
      })
      openMessage()
      return
    }
    const delta = `Step ${String(step)}: checking module state and streaming incremental notes.\n`
    openBlockText += delta
    emitStream({
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: delta }
    })
  }, STREAM_LOAD_INTERVAL_MS)
  streamLoadTimer = interval
}

const qaWaiting = []
function startTurn(frame) {
  // QA: a prompt sent while a timed turn runs waits for its end, as the CLI queues it
  if (turnTimer) { turnLog(`QUEUED ${qaText(frame.message)}`); qaWaiting.push(frame); return }
  clearActiveTurnTimers()
  // What the agent was sent, beside the launch log, so a spec can read its exact input.
  fs.appendFileSync(
    launchLog.replace(/\.jsonl$/, '-inputs.jsonl'),
    `${JSON.stringify(frame.message)}\n`
  )
  // The CLI's --replay-user-messages echo, which opens the turn.
  frame.uuid ??= randomUUID()
  write({ ...frame, isReplay: true })
  qaUser(frame)
  runPromptCommands(promptText(frame.message))
  const prompt = JSON.stringify(frame.message ?? '')
  // QA: "limit-<seconds>" ends the turn on a five-hour usage limit that resets after that time
  const limit = /^limit-(\d+)/.exec(qaText(frame.message))
  if (limit) {
    const resetsAt = Math.floor(Date.now() / 1000) + Number(limit[1]), info = { status: 'rejected', rateLimitType: 'five_hour', resetsAt }, said = "You've hit your session limit"
    turnTimer = setTimeout(() => {
      turnTimer = null; turnLog(`LIMIT resets ${resetsAt * 1000}`)
      write({ type: 'rate_limit_event', rate_limit_info: info, session_id: sessionId, uuid: randomUUID() })
      write({ type: 'assistant', uuid: randomUUID(), session_id: sessionId, parent_tool_use_id: null, error: 'rate_limit', api_error: 'usage_limit_reached', api_error_params: { rate_limit_info: info }, message: { id: randomUUID(), role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: said }] } })
      write({ type: 'result', subtype: 'success', uuid: randomUUID(), session_id: sessionId, is_error: true, api_error_status: 429, terminal_reason: 'completed', result: said })
    }, 500)
    return
  }
  if (prompt.includes('stream-load')) {
    startStreamLoadTurn()
    return
  }
  // a bot in a group names another one in its answer: that wakes it
  const hand = /hand-over-to (\w+)/.exec(prompt)
  if (hand) {
    turnLog(`hands over to ${hand[1]}`)
    turnTimer = setTimeout(() => finishTurn(`@${hand[1]} please go on with it.`), 1500)
    return
  }
  // QA #57828: a turn that ends when the script says so (file told-finish or told-exit), and an agent whose child outlives the end of its input
  if (prompt.includes('until-told')) {
    const name = /until-told(-[a-z0-9]+)?/.exec(prompt)[1] ?? ''; turnLog('start until-told' + name)
    const told = (n) => fs.existsSync(qaP.join(qaP.dirname(launchLog), n + name)), wait = setInterval(() => {
      if (!told('told-finish') && !told('told-exit')) return
      clearInterval(wait); finishTurn(`Finished until-told${name}.`)
      if (told('told-exit')) setTimeout(() => { turnLog('EXIT by itself'); process.exit(0) }, 1500)
    }, 400)
    return
  }
  if (prompt.includes('hold-child')) {
    const child = require('node:child_process').spawn('ping.exe', ['-n', '9000', '127.0.0.1'], { stdio: 'ignore', windowsHide: true })
    qaStays = true; turnLog(`CHILD ${child.pid}`)
    turnTimer = setTimeout(() => finishTurn('Finished hold-child.'), 1000)
    return
  }
  const timed = /turn-(\d+)/.exec(prompt)
  if (timed) {
    turnLog(`start turn-${timed[1]}`)
    turnTimer = setTimeout(() => finishTurn(`Finished turn-${timed[1]}.`), Number(timed[1]) * 1000)
    return
  }
  if (prompt.includes('show-paths')) {
    // the project folder is this folder; its worktree "in" is beside it
    const here = process.cwd(), beside = here.replace(/[^\\/]+$/, 'in'), md = (x) => x.replaceAll('\\', '\\\\')
    turnTimer = setTimeout(() => finishTurn(`Finished turn-paths. See [link-project](<${md(here + '\\proj.txt')}>) and [link-worktree](<${md(beside + '\\tree.txt')}>).\n\nAlso \`${here}\\proj.txt\` and \`${beside}\\tree.txt\`.`), 500)
    return
  }
  const named = /show-full (\\\\\S+)/.exec(prompt)
  if (named) {
    turnTimer = setTimeout(() => finishTurn(`Finished turn-full. See [link-bare](a.txt) and [link-full](<${named[1].replaceAll('\\', '\\\\')}>).`), 500)
    return
  }
  if (prompt.includes('show-names')) {
    // a bare name, the full path, and a path in the plain text
    const here = process.cwd(), md = (x) => x.replaceAll('\\', '\\\\')
    turnTimer = setTimeout(() => finishTurn(`Finished turn-names. See [link-bare](a.txt) and [link-full](<${md(here + '\\full.txt')}>).\n\nThe text is in ${md(here + '\\plain.txt')} now.\n\nThe other one is ./sub/rel.txt here.`), 500)
    return
  }
  if (prompt.includes('show-shot')) {
    turnTimer = setTimeout(() => finishTurn('Finished turn-shot. Here it is:\n\n![Shot](docs/shot.png)'), 500)
    return
  }
  if (prompt.includes('show-links')) {
    turnLog('start links')
    turnTimer = setTimeout(() => finishTurn('Finished turn-links. See [a.txt](a.txt) and `a.txt`.\n\n![pic](pic.png)'), 500)
    return
  }
  if (prompt.includes('ask-approval') || prompt.includes('ask-question')) {
    const question = prompt.includes('ask-question')
    const id = `toolu_${randomUUID().replaceAll('-', '').slice(0, 20)}`
    const name = question ? 'AskUserQuestion' : 'Bash'
    const input = question
      ? { questions: [{ question: 'Which color?', header: 'Color', multiSelect: false, options: [{ label: 'Red', description: 'r' }, { label: 'Blue', description: 'b' }] }] }
      : { command: 'touch /tmp/qa-approved', description: 'Create a marker' }
    write({ type: 'assistant', uuid: randomUUID(), session_id: sessionId, parent_tool_use_id: null, message: { id: randomUUID(), role: 'assistant', model: 'claude-fake', content: [{ type: 'tool_use', id, name, input }] } })
    asked = { id, name }
    turnLog(`asking ${name}`)
    write({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'can_use_tool', tool_name: name, input, tool_use_id: id } })
    return
  }
  const slow = prompt.includes('slow')
  const pluginUi = prompt.includes('plugin-ui')
  const replyText = prompt.includes('long-reply') ? longReply() : 'Stub reply.'
  if (prompt.includes('plugin-focus')) {
    write({
      type: 'system',
      subtype: 'ui_panes',
      session_id: sessionId,
      uuid: randomUUID(),
      panes: [{ id: 'blast-radius', title: 'Blast Radius', plugin: 'blast-radius', rows: 10 }],
      shown_id: 'blast-radius',
      focused_id: null,
      focus_requested_id: 'blast-radius'
    })
    return
  }
  turnTimer = setTimeout(
    () => {
      turnTimer = null
      if (pluginUi) {
        const ui = { type: 'system', plugin: 'e2e-board', session_id: sessionId }
        write({
          ...ui,
          subtype: 'ui_status',
          text: 'PR 6 · 진행 13 · 대기 6   /board',
          uuid: randomUUID()
        })
        write({
          ...ui,
          subtype: 'ui_toast',
          text: 'Board synced',
          timeout_ms: 3000,
          uuid: randomUUID()
        })
      }
      write({
        type: 'assistant',
        uuid: randomUUID(),
        session_id: sessionId,
        parent_tool_use_id: null,
        message: {
          id: randomUUID(),
          role: 'assistant',
          model: 'claude-fake',
          content: [{ type: 'text', text: replyText }]
        }
      })
      write({
        type: 'result',
        subtype: 'success',
        uuid: randomUUID(),
        session_id: sessionId,
        is_error: false,
        terminal_reason: 'completed',
        result: replyText
      })
    },
    prompt.includes('slowest') ? 30 * SLOW_TURN_MS : slow ? SLOW_TURN_MS : TURN_MS
  )
}

function turnLog(text) {
  fs.appendFileSync(`${launchLog}.turns.log`, `${new Date().toISOString()} pid=${process.pid} ${process.cwd()} ${text}\n`)
}

function finishTurn(text) {
  turnTimer = null
  turnLog(`FINISH ${text}`)
  text += ` I remember ${qaSeen.length}: ${qaSeen.join(' / ')}.`
  const qaU = randomUUID(); const qaM = { id: randomUUID(), role: 'assistant', model: 'claude-fake', stop_reason: 'end_turn', content: [{ type: 'text', text }] }; qaRow('assistant', qaU, qaM)
  write({ type: 'assistant', uuid: qaU, session_id: sessionId, parent_tool_use_id: null, message: qaM })
  write({ type: 'result', subtype: 'success', uuid: randomUUID(), session_id: sessionId, is_error: false, terminal_reason: 'completed', result: text })
  if (qaWaiting.length) startTurn(qaWaiting.shift())
}

let asked = null
var qaStays = false
function interruptTurn() {
  turnLog('INTERRUPT')
  if (!turnTimer && !streamLoadTimer) {
    return
  }
  clearActiveTurnTimers()
  write({
    type: 'result',
    subtype: 'error_during_execution',
    is_error: true,
    session_id: sessionId,
    parent_tool_use_id: null
  })
}

let buffer = ''
let initSent = false
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += String(chunk)
  let index
  while ((index = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, index).trim()
    buffer = buffer.slice(index + 1)
    let frame
    try {
      frame = line ? JSON.parse(line) : null
    } catch {
      frame = null
    }
    fs.appendFileSync(
      `${launchLog}.requests.jsonl`,
      `${JSON.stringify({
        pid: process.pid,
        type: frame?.type ?? null,
        subtype: frame?.request?.subtype ?? null
      })}\n`
    )
    if (frame?.type === 'user') {
      startTurn(frame)
      continue
    }
    if (frame?.type === 'control_response' && asked) {
      const answered = asked
      asked = null
      turnLog(`answered ${JSON.stringify(frame.response?.response ?? null).slice(0, 200)}`)
      write({ type: 'user', uuid: randomUUID(), session_id: sessionId, parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: answered.id, content: 'done' }] } })
      setTimeout(() => finishTurn(`Answered ${answered.name}.`), 3000)
      continue
    }
    if (frame?.type !== 'control_request') {
      continue
    }
    const subtype = frame.request?.subtype
    if (subtype === 'interrupt') {
      interruptTurn()
    }
    write({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: frame.request_id,
        response: subtype === 'initialize' ? initializeResponse : {}
      }
    })
    // QA: while this file exists the agent dies before it says that the chat is open, as after a crash in the first turn
    if (fs.existsSync(qaP.join(qaP.dirname(launchLog), 'no-init'))) { if (subtype === 'initialize') turnLog('no init sent'); continue }
    if (subtype === 'initialize' && !initSent) {
      initSent = true
      write({
        type: 'system',
        subtype: 'init',
        session_id: sessionId,
        uuid: randomUUID(),
        model: 'claude-fake',
        cwd: process.cwd(),
        tools: [],
        mcp_servers: [],
        permissionMode: 'default',
        slash_commands: [],
        apiKeySource: 'none',
        output_style: 'default'
      })
    }
  }
})
process.stdin.on('end', () => { if (qaStays) { turnLog('INPUT ENDED, stays'); setInterval(() => {}, 1000) } else process.exit(0) })
