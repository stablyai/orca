import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { AcpSessionRuntime } from '../protocol/acp-session-runtime'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import type { AcpTextTaskLaunch } from './acp-text-task-launch'
import { AcpWarmSidecarPool } from './acp-warm-sidecar-pool'

vi.mock('./acp-text-task-launch', () => ({
  acpTextTaskLaunch: vi.fn()
}))

import { acpTextTaskLaunch } from './acp-text-task-launch'

type RpcMessage = { id?: number; method: string; params?: Record<string, unknown> }

function parseRpcMessage(line: string): RpcMessage {
  const parsed: unknown = JSON.parse(line)
  if (!parsed || typeof parsed !== 'object' || !('method' in parsed)) {
    throw new Error('Invalid JSON-RPC line')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: verified object with method property from test peer.
  return parsed as RpcMessage
}

/** Runs a real AcpSessionRuntime over in-memory JSON-RPC streams so session lifecycle matches production. */
function makeStreamConnection(behavior: {
  reply?: string
  emitToolCall?: boolean
  delayInitialize?: Promise<void>
}) {
  const agentToClient = new PassThrough()
  const clientToAgent = new PassThrough()
  const exitHandlers = new Set<() => void>()
  let exited = false
  let sessionCounter = 0
  const openSessions = new Set<string>()
  const log: {
    newSessions: string[]
    closedSessions: string[]
    modelsSet: string[]
    closeCalls: number
  } = {
    newSessions: [],
    closedSessions: [],
    modelsSet: [],
    closeCalls: 0
  }

  let buffer = ''
  clientToAgent.setEncoding('utf8')
  clientToAgent.on('data', (chunk: string) => {
    buffer += chunk
    let newlineIndex = buffer.indexOf('\n')
    while (newlineIndex !== -1) {
      const line = buffer.slice(0, newlineIndex).trim()
      buffer = buffer.slice(newlineIndex + 1)
      if (line) {
        void handleRequest(parseRpcMessage(line))
      }
      newlineIndex = buffer.indexOf('\n')
    }
  })

  const send = (payload: unknown): void => {
    if (!exited) {
      agentToClient.write(`${JSON.stringify(payload)}\n`)
    }
  }

  async function handleRequest(msg: RpcMessage): Promise<void> {
    if (msg.method === 'initialize') {
      if (behavior.delayInitialize) {
        await behavior.delayInitialize
      }
      send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, authMethods: [] } })
      return
    }
    if (msg.method === 'session/new') {
      const sessionId = `sess-${++sessionCounter}`
      openSessions.add(sessionId)
      log.newSessions.push(sessionId)
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          sessionId,
          models: {
            currentModelId: 'gemini-4-neon-high',
            availableModels: [
              { modelId: 'gemini-4-neon-high', name: 'Neon High' },
              { modelId: 'gemini-4-hydrogen-low', name: 'Hydrogen Low' }
            ]
          }
        }
      })
      return
    }
    if (msg.method === 'session/set_model') {
      log.modelsSet.push(String(msg.params?.modelId ?? ''))
      send({ jsonrpc: '2.0', id: msg.id, result: {} })
      return
    }
    if (msg.method === 'session/prompt') {
      const sessionId = String(msg.params?.sessionId ?? '')
      if (!openSessions.has(sessionId)) {
        send({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32000, message: `Session not found: ${sessionId}` }
        })
        return
      }
      if (behavior.emitToolCall) {
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId,
            update: {
              sessionUpdate: 'tool_call',
              toolCallId: 'tc-1',
              title: 'read',
              status: 'in_progress'
            }
          }
        })
        send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'cancelled' } })
        return
      }
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: behavior.reply ?? 'run the tests' }
          }
        }
      })
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
      return
    }
    if (msg.method === 'session/close') {
      const sessionId = String(msg.params?.sessionId ?? '')
      openSessions.delete(sessionId)
      log.closedSessions.push(sessionId)
      send({ jsonrpc: '2.0', id: msg.id, result: {} })
    }
  }

  class StreamConnection extends AcpSessionRuntime {
    get exited(): boolean {
      return exited
    }

    onExit(cb: () => void): void {
      exitHandlers.add(cb)
    }

    override async close(): Promise<boolean> {
      log.closeCalls += 1
      exited = true
      super.close()
      agentToClient.end()
      clientToAgent.end()
      for (const cb of exitHandlers) {
        cb()
      }
      return true
    }
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: StreamConnection extends AcpSessionRuntime and adds the exit/close members AcpWarmSidecarPool uses.
  const connection = new StreamConnection(
    agentToClient,
    clientToAgent
  ) as unknown as AcpStructuredConnection
  return { connection, log }
}

function makeSpec(): AcpLaunchSpec {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sidecar pool accesses only agent, command, args, and dialect on the spec.
  return {
    agent: 'antigravity',
    command: 'agy',
    args: () => ['acp'],
    dialect: {}
  } as unknown as AcpLaunchSpec
}

function makePoolDeps(
  connect: AcpStructuredSessionAdapterDeps['connect']
): Pick<
  AcpStructuredSessionAdapterDeps,
  'spec' | 'textTaskLaunch' | 'connect' | 'dataDirectory' | 'logger'
> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: acpTextTaskLaunch is mocked so textTaskLaunch is passed through as an opaque token.
  const textTaskLaunch = {} as unknown as AcpStructuredSessionAdapterDeps['textTaskLaunch']
  return {
    spec: makeSpec(),
    textTaskLaunch,
    connect,
    dataDirectory: '/tmp/orca-test'
  }
}

function makeAccountHome(path: string): AgentSessionAccountHome {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture account home passed to mocked acpTextTaskLaunch.
  return { kind: 'legacy', variable: 'GEMINI_HOME', path } as unknown as AgentSessionAccountHome
}

function mockTaskLaunch(releaseSpy: () => void): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal prepared launch matching what openWarmSidecarWorker forwards to connect.
  const prepared = {
    spec: makeSpec(),
    command: 'agy',
    env: {},
    envToDelete: []
  } as unknown as Awaited<ReturnType<AcpTextTaskLaunch['prepare']>>
  const launch: AcpTextTaskLaunch = {
    prepare: async () => prepared,
    release: releaseSpy
  }
  vi.mocked(acpTextTaskLaunch).mockResolvedValue(launch)
}

describe('AcpWarmSidecarPool', () => {
  it('reuses one warm connection across turns with fresh session/new per turn and coalesces concurrent cold starts', async () => {
    const release = vi.fn()
    mockTaskLaunch(release)
    const gate = Promise.withResolvers<void>()
    const created: ReturnType<typeof makeStreamConnection>[] = []
    const connect = vi.fn(() => {
      const inst = makeStreamConnection({ reply: 'run the tests', delayInitialize: gate.promise })
      created.push(inst)
      return inst.connection
    })
    const pool = new AcpWarmSidecarPool(makePoolDeps(connect), { idleTimeoutMs: 60_000 })
    const home = makeAccountHome('/tmp/h1')

    const p1 = pool.run({ accountHome: home, prompt: 'turn 1' })
    const p2 = pool.run({ accountHome: home, prompt: 'turn 2' })
    gate.resolve()
    const [r1, r2] = await Promise.all([p1, p2])

    expect(r1).toBe('run the tests')
    expect(r2).toBe('run the tests')
    expect(created).toHaveLength(1)
    expect(created[0].log.newSessions).toEqual(['sess-1', 'sess-2'])
    expect(created[0].log.closedSessions).toEqual(['sess-1', 'sess-2'])
    expect(created[0].log.modelsSet).toEqual(['gemini-4-hydrogen-low', 'gemini-4-hydrogen-low'])

    expect(await pool.closeAll()).toBe(true)
    expect(created[0].log.closeCalls).toBe(1)
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('aborts, closes, and releases worker on tool work, and opens circuit breaker after threshold', async () => {
    const release = vi.fn()
    mockTaskLaunch(release)
    const created: ReturnType<typeof makeStreamConnection>[] = []
    const connect = vi.fn(() => {
      const inst = makeStreamConnection({ emitToolCall: true })
      created.push(inst)
      return inst.connection
    })
    let clock = 1_000
    const pool = new AcpWarmSidecarPool(makePoolDeps(connect), {
      breakerThreshold: 2,
      breakerCooldownMs: 60_000,
      now: () => clock
    })
    const home = makeAccountHome('/tmp/h2')

    expect(await pool.run({ accountHome: home, prompt: 'p1' })).toBeNull()
    expect(created[0].log.closeCalls).toBe(1)
    expect(release).toHaveBeenCalledTimes(1)

    expect(await pool.run({ accountHome: home, prompt: 'p2' })).toBeNull()
    expect(created[1].log.closeCalls).toBe(1)
    expect(release).toHaveBeenCalledTimes(2)

    expect(await pool.run({ accountHome: home, prompt: 'p3' })).toBeNull()
    expect(created).toHaveLength(2)

    clock += 61_000
    expect(await pool.run({ accountHome: home, prompt: 'p4' })).toBeNull()
    expect(created).toHaveLength(3)
    expect(await pool.closeAll()).toBe(true)
  })
})
