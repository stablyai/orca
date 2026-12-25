import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { ForwardedProviderInput } from '../../provider-process/provider-input-readiness'
import { RelayedProviderInput } from '../../provider-relay/relayed-provider-input'
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { describe, expect, it, vi } from 'vitest'
import {
  ClaudeControlRequestTimeoutError,
  createClaudeControlSurface
} from '../sdk-transport/claude-agent-sdk-control-requests'
import { stopCurrentClaudeBackgroundTasks } from '../structured/turns/claude-structured-control-actions'
import { ClaudeKeptAgentQuery } from './claude-kept-agent-query'

type Line = Record<string, unknown> & { request_id?: string; request?: Record<string, unknown> }

/** A real SDK query over a stand-in child: every line it writes, answered with `success`. */
async function sdkRig(holdInitialize = false, relayed = false) {
  const { query } = await import('@anthropic-ai/claude-agent-sdk')
  const initialize = Promise.withResolvers<() => void>()
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const direct = new ForwardedProviderInput()
  direct.forwardTo(stdin)
  const input = relayInput(async (line) => {
    stdin.write(line)
  })
  const child = Object.assign(new EventEmitter(), {
    stdin: relayed ? input : direct,
    stdout,
    stderr: new PassThrough(),
    killed: false,
    exitCode: null,
    kill: () => true
  })
  const written: Line[] = []
  let text = ''
  stdin.on('data', (chunk: Buffer) => {
    text += chunk.toString()
    const parts = text.split('\n')
    text = parts.pop() ?? ''
    for (const part of parts.filter(Boolean)) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SDK's own wire lines.
      const line = JSON.parse(part) as Line
      written.push(line)
      if (line.type === 'control_request') {
        const held = holdInitialize && line.request?.subtype === 'initialize'
        const response = {
          subtype: 'success',
          request_id: line.request_id,
          response: held ? { mcp_servers_applied: true } : {}
        }
        const reply = () =>
          stdout.write(`${JSON.stringify({ type: 'control_response', response })}\n`)
        if (held) {
          initialize.resolve(reply)
        } else {
          reply()
        }
      }
    }
  })
  const prompts: SDKUserMessage[] = []
  let wake: (() => void) | null = null
  const session = query({
    prompt: (async function* () {
      for (;;) {
        const next = prompts.shift()
        if (next) {
          yield next
        } else {
          await new Promise<void>((resolve) => (wake = resolve))
        }
      }
    })(),
    options: {
      pathToClaudeCodeExecutable: '/bin/false',
      ...(holdInitialize
        ? {
            mcpServersDelivery: 'initialize' as const,
            mcpServers: { example: { command: 'fake' } }
          }
        : {}),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SDK only writes stdin and reads stdout of this stand-in.
      spawnClaudeCodeProcess: () => child as never
    }
  })
  const release = holdInitialize ? await initialize.promise : () => {}
  if (!holdInitialize) {
    await session.initializationResult()
  }
  const push = (message: SDKUserMessage) => {
    prompts.push(message)
    wake?.()
  }
  return { session, written, push, release, input, direct, stdin }
}

function relayInput(write: (line: string) => Promise<void>) {
  return new RelayedProviderInput(
    {
      state: () => 'attached',
      ready: async () => {},
      reattached: async () => {},
      write
    },
    async () => {}
  )
}

/** The kept-agent query, answering each request it writes with `success`. */
function keptRig(block?: (line: string) => Promise<void> | undefined) {
  const written: Line[] = []
  const input: RelayedProviderInput = relayInput(async (text) => {
    const pending = block?.(text)
    if (pending) {
      return pending
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the kept query's own wire lines.
    const line = JSON.parse(text) as Line
    written.push(line)
    queueMicrotask(() =>
      kept.observe({
        type: 'control_response',
        response: { subtype: 'success', request_id: line.request_id, response: {} }
      })
    )
  })
  const kept = new ClaudeKeptAgentQuery(
    (line) =>
      new Promise<void>((resolve, reject) => {
        input.write(line, (error) => (error ? reject(error) : resolve()))
      }),
    {}
  )
  return { kept, written, input }
}

function reviewedStops(
  connection: ReturnType<typeof createClaudeControlSurface>,
  owner: () => number
) {
  const session = {
    connection,
    fence: 1,
    acquisitionGeneration: 'a'
  }
  const acknowledged: string[] = []
  const stop = (reviewed: number) =>
    stopCurrentClaudeBackgroundTasks({
      sessions: new Map([['chat', session]]),
      sessionId: 'chat',
      session,
      fence: 1,
      timeoutMs: 1000,
      taskIds: ['shell'],
      requireImmediate: true,
      targetCurrent: (id) => id === 'shell' && owner() === reviewed,
      acknowledge: ({ taskId }) => acknowledged.push(taskId)
    })
  return { stop, acknowledged }
}

it('does not write or acknowledge a Claude stop if its task ID changes hands before dispatch', async () => {
  const { kept, written, input } = keptRig()
  let owner = 1
  const { stop, acknowledged } = reviewedStops(
    createClaudeControlSurface(kept, { input }),
    () => owner
  )
  const stale = stop(owner)
  owner++
  expect(await stale).toEqual({ cancelled: false })
  expect(written).toEqual([])
  expect(acknowledged).toEqual([])
  expect(await stop(owner)).toEqual({ cancelled: true })
  expect(written.map((line) => line.request)).toEqual([{ subtype: 'stop_task', task_id: 'shell' }])
  expect(acknowledged).toEqual(['shell'])
})

it('never stores a reviewed stop behind another relay write or retries it for a replacement', async () => {
  const gate = Promise.withResolvers<void>()
  let full = true
  let refusals = 0
  const { kept, written, input } = keptRig((line) => {
    if (line === 'earlier') {
      return gate.promise
    }
    if (full) {
      refusals++
      return Promise.reject(new Error('Relay input is full'))
    }
    return undefined
  })
  let owner = 1
  const { stop, acknowledged } = reviewedStops(
    createClaudeControlSurface(kept, { input }),
    () => owner
  )
  try {
    input.write('earlier')
    expect(await stop(owner)).toEqual({ cancelled: false })
    owner++
    gate.resolve()
    await input.settled
    expect(await stop(owner)).toEqual({ cancelled: false })
    expect(refusals).toBe(1)
    full = false
    owner++
    // A normal control still passes. No stale task stop may precede it.
    await kept.mcpServerStatus()
    // The simulated CLI can answer before Writable finishes the preceding write.
    await input.settled
    expect(written.map((line) => line.request?.subtype)).toEqual(['mcp_status'])
    expect(acknowledged).toEqual([])
    expect(await stop(owner)).toEqual({ cancelled: true })
    expect(acknowledged).toEqual(['shell'])
  } finally {
    gate.resolve()
    kept.close()
    input.destroy()
  }
})

it('checks ownership at relay dispatch for a fresh SDK query without breaking later controls', async () => {
  const sdk = await sdkRig(false, true)
  const connection = createClaudeControlSurface(sdk.session, { input: sdk.input })
  let owner = 1
  try {
    await sdk.input.settled
    const { stop } = reviewedStops(connection, () => owner++)
    expect(await stop(1)).toEqual({ cancelled: false })
    await connection.mcpServerStatus()
    const fresh = reviewedStops(connection, () => owner)
    expect(await fresh.stop(owner)).toEqual({ cancelled: true })
    expect(sdk.written.filter((line) => line.request?.subtype === 'stop_task')).toHaveLength(1)
  } finally {
    sdk.session.close()
    sdk.input.destroy()
  }
})

it('never leaves a reviewed stop in a paused direct pipe for the next owner of the ID', async () => {
  const sdk = await sdkRig()
  const connection = createClaudeControlSurface(sdk.session, { direct: sdk.direct })
  let owner = 1
  const { stop, acknowledged } = reviewedStops(connection, () => owner)
  const stops = () => sdk.written.filter((line) => line.request?.subtype === 'stop_task')
  try {
    sdk.stdin.pause()
    sdk.direct.write('\n')
    expect(sdk.direct.writableLength).toBe(0)
    expect(sdk.stdin.readableLength).toBe(1)
    const pending = stop(owner)
    await Promise.resolve()
    owner++
    sdk.stdin.resume()
    expect(await pending).toEqual({ cancelled: false })
    await connection.mcpServerStatus()
    expect(stops()).toHaveLength(0)
    expect(acknowledged).toEqual([])
    expect(await stop(owner)).toEqual({ cancelled: true })
    expect(stops()).toHaveLength(1)
  } finally {
    sdk.stdin.resume()
    sdk.session.close()
  }
})

it('never queues a reviewed stop behind SDK initialization for a later owner of the ID', async () => {
  const sdk = await sdkRig(true)
  const connection = createClaudeControlSurface(sdk.session, { direct: sdk.direct })
  let owner = 1
  const { stop, acknowledged } = reviewedStops(connection, () => owner)
  const stops = () => sdk.written.filter((line) => line.request?.subtype === 'stop_task')
  try {
    const pending = stop(owner)
    // Let the control reach the SDK while its initialize response is still held.
    await Promise.resolve()
    owner++
    sdk.release()
    await sdk.session.initializationResult()
    expect(await pending).toEqual({ cancelled: false })
    expect(acknowledged).toEqual([])
    // Drain earlier controls before inspecting the simulated child's input.
    await connection.mcpServerStatus()
    expect(stops()).toHaveLength(0)
    expect(await stop(owner)).toEqual({ cancelled: true })
    expect(stops()).toHaveLength(1)
  } finally {
    sdk.session.close()
  }
})

it('retires only the expired kept control request when replies arrive late', async () => {
  vi.useFakeTimers()
  const written: Line[] = []
  const query = new ClaudeKeptAgentQuery(async (text) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the kept query's own wire lines.
    written.push(JSON.parse(text) as Line)
  }, {})
  const controls = createClaudeControlSurface(query)
  const expired = expect(
    controls.setPermissionMode('plan', { timeoutMs: 10 })
  ).rejects.toBeInstanceOf(ClaudeControlRequestTimeoutError)
  const live = controls.setPermissionMode('acceptEdits', { timeoutMs: 100 })
  try {
    await vi.advanceTimersByTimeAsync(10)
    await expired

    const reply = (line: Line) => ({
      type: 'control_response',
      response: { request_id: line.request_id, subtype: 'success' }
    })
    expect(written).toHaveLength(2)
    const [oldReply, liveReply] = written.map(reply)
    const expiredStillMatched = query.answers(JSON.stringify(oldReply))
    expect(query.observe(oldReply)).toBe(true)
    expect(query.answers(JSON.stringify(liveReply))).toBe(true)
    expect(query.observe(liveReply)).toBe(true)
    await live
    expect(expiredStillMatched).toBe(false)
  } finally {
    query.close()
    await live.catch(() => {})
    vi.useRealTimers()
  }
})

// Each call the chat makes on a running Claude agent, made on the SDK's query and the kept query.
const CALLS: [string, (query: ClaudeKeptAgentQuery) => Promise<unknown>][] = [
  ['interrupt', (q) => q.interrupt()],
  ['interrupt queued', (q) => q.interrupt({ cancelQueued: true })],
  ['set_model', (q) => q.setModel('claude-opus-5-5')],
  ['set_model default', (q) => q.setModel(undefined)],
  ['set_permission_mode', (q) => q.setPermissionMode('acceptEdits')],
  ['apply_flag_settings', (q) => q.applyFlagSettings({ model: 'claude-opus-5-5' })],
  ['stop_task', (q) => q.stopTask('task-1')],
  ['background_tasks', (q) => q.backgroundTasks('toolu-1')],
  ['mcp_status', (q) => q.mcpServerStatus()],
  ['mcp_read_resource', (q) => q.readMcpResource('srv', 'ui://srv/app.html')],
  ['get_context_usage', (q) => q.getContextUsage({ detail: 'summary' })],
  ['mcp_reconnect', (q) => q.reconnectMcpServer('srv')],
  ['mcp_toggle', (q) => q.toggleMcpServer('srv', false)],
  ['mcp_authenticate', (q) => q.mcpAuthenticate('srv')],
  ['mcp_oauth_callback_url', (q) => q.mcpSubmitOAuthCallbackUrl('srv', 'http://127.0.0.1/cb')],
  ['rename_session', (q) => q.renameSession('Title', 'sess-1')],
  ['set_prompt_suggestions_paused', (q) => q.setPromptSuggestionsPaused(true)],
  ['get_settings', (q) => q.getSettings()],
  ['cancel_async_message', (q) => q.cancelAsyncMessage('uuid-1')]
]

describe('kept Claude agent wire contract (pinned SDK)', () => {
  it('writes every control request exactly as the SDK does', async () => {
    const sdk = await sdkRig()
    const { kept, written } = keptRig()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SDK's query has each of these methods at runtime (some are absent from its declaration).
    const sdkQuery = sdk.session as unknown as ClaudeKeptAgentQuery
    for (const [name, call] of CALLS) {
      const before = sdk.written.length
      await call(sdkQuery)
      const theirs = sdk.written.slice(before).filter((line) => line.type === 'control_request')
      written.length = 0
      await call(kept)
      expect({ name, request: written.map((line) => line.request) }).toEqual({
        name,
        request: theirs.map((line) => line.request)
      })
      expect(written.every((line) => typeof line.request_id === 'string')).toBe(true)
    }
    sdk.session.close()
  })

  it('writes a chat message exactly as the SDK does', async () => {
    const sdk = await sdkRig()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a dispatch-shaped envelope, with fields the declaration omits.
    const message = {
      type: 'user',
      session_id: 'sess-1',
      parent_tool_use_id: null,
      uuid: '11111111-2222-3333-4444-555555555555',
      priority: 'now',
      message: { role: 'user', content: [{ type: 'text', text: 'hello' }] }
    } as unknown as SDKUserMessage
    const before = sdk.written.length
    sdk.push(message)
    await vi.waitFor(() => expect(sdk.written.length).toBeGreaterThan(before))
    // The kept connection writes each message as one JSON line, unchanged.
    expect(sdk.written.slice(before)).toEqual([JSON.parse(JSON.stringify(message))])
    sdk.session.close()
  })
})
