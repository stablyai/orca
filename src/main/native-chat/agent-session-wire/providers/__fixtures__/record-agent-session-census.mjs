// Records a scrubbed wire-frame sample when a pinned CLI or SDK version changes.
// Usage: node .../record-agent-session-census.mjs --agent <claude|codex|acp> --out <file.jsonl>
//   [--bin <path>] [--cwd <dir>] [--prompt <text>] [--arg <arg>...]
// Never run against a personal account; use a throwaway home and sandboxed/local endpoint.

import { spawn } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import process from 'node:process'
import readline from 'node:readline'
import { parseArgs } from 'node:util'

const { values: v } = parseArgs({
  options: {
    agent: { type: 'string' },
    bin: { type: 'string', default: '' },
    cwd: { type: 'string', default: process.cwd() },
    out: { type: 'string' },
    prompt: { type: 'string', default: 'Say hello.' },
    arg: { type: 'string', multiple: true, default: [] }
  }
})
if (!v.agent || !v.out) {
  throw new Error('Pass --agent <claude|codex|acp> --out <file.jsonl>.')
}

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const ISO_RE = /20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g

function scrub(val, ids) {
  if (typeof val === 'string') {
    return val
      .replaceAll(v.cwd, '/workspace/project')
      .replace(/\/(?:home|Users)\/[^/\s"\\]+/g, '/home/dev')
      .replace(UUID_RE, (id) => {
        const mapped =
          ids.get(id) ?? `00000000-0000-4000-8000-${String(ids.size + 1).padStart(12, '0')}`
        ids.set(id, mapped)
        return mapped
      })
      .replace(ISO_RE, '2026-01-01T00:00:00.000Z')
  }
  if (Array.isArray(val)) {
    return val.map((item) => scrub(item, ids))
  }
  return val && typeof val === 'object'
    ? Object.fromEntries(Object.entries(val).map(([k, x]) => [k, scrub(x, ids)]))
    : val
}

async function recordClaude() {
  const sdk = createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk')
  const { query } = await import(sdk)
  const frames = []
  const prompt = (async function* () {
    const content = [{ type: 'text', text: v.prompt }]
    yield { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null }
  })()
  const options = {
    includePartialMessages: true,
    perTaskStopAffordance: true,
    cwd: v.cwd,
    env: { ...process.env, CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1' },
    ...(v.bin ? { pathToClaudeCodeExecutable: v.bin } : {}),
    permissionMode: 'bypassPermissions',
    allowDangerouslySkipPermissions: true
  }
  for await (const message of query({ prompt, options })) {
    frames.push({ message })
    if (message.type === 'result') {
      break
    }
  }
  return frames
}

async function recordJsonRpc(cmd, args, run) {
  const child = spawn(cmd, args, { cwd: v.cwd, stdio: ['pipe', 'pipe', 'inherit'] })
  const frames = []
  const waiters = new Map()
  let nextId = 1
  const send = (message) => {
    frames.push({ direction: 'out', message })
    child.stdin.write(`${JSON.stringify(message)}\n`)
  }
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = nextId++
      waiters.set(id, { resolve, reject })
      send({ jsonrpc: '2.0', id, method, params })
    })
  const rl = readline.createInterface({ input: child.stdout })
  rl.on('line', (line) => {
    if (!line.trim()) {
      return
    }
    const msg = JSON.parse(line)
    frames.push({ direction: 'in', message: msg })
    const w = 'id' in msg && !('method' in msg) ? waiters.get(msg.id) : undefined
    if (w) {
      waiters.delete(msg.id)
      const err = msg.error ? new Error(msg.error.message ?? 'RPC error') : null
      ;(err ? w.reject : w.resolve)(err ?? msg.result)
    }
  })
  try {
    await run({ send, request })
  } finally {
    rl.close()
    child.kill('SIGTERM')
  }
  return frames
}

const info = { name: 'orca', title: 'Orca', version: '0.0.0' }
const textBlock = [{ type: 'text', text: v.prompt }]
let frames
if (v.agent === 'claude') {
  frames = await recordClaude()
} else if (v.agent === 'codex') {
  const init = {
    clientInfo: { ...info, name: 'orca_desktop' },
    capabilities: { experimentalApi: true }
  }
  frames = await recordJsonRpc(
    v.bin || 'codex',
    ['app-server', ...v.arg],
    async ({ send, request }) => {
      await request('initialize', init)
      send({ jsonrpc: '2.0', method: 'initialized' })
      const { thread } = await request('thread/start', { cwd: v.cwd })
      await request('turn/start', { threadId: thread.id, input: textBlock })
    }
  )
} else if (v.agent === 'acp' && v.bin) {
  const fs = { readTextFile: false, writeTextFile: false }
  const clientCapabilities = { fs, terminal: false, elicitation: { form: {} } }
  const args = v.arg.length > 0 ? v.arg : ['acp']
  frames = await recordJsonRpc(v.bin, args, async ({ request }) => {
    await request('initialize', { protocolVersion: 1, clientCapabilities, clientInfo: info })
    const { sessionId } = await request('session/new', { cwd: v.cwd, mcpServers: [] })
    await request('session/prompt', { sessionId, prompt: textBlock })
  })
} else {
  throw new Error('Use --agent claude, --agent codex, or --agent acp --bin <path>.')
}
const ids = new Map()
const out = frames.map((f) => JSON.stringify(scrub(f, ids))).join('\n')
await writeFile(v.out, `${out}\n`, 'utf8')
