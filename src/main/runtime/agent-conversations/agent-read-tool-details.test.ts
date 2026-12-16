import { afterEach, expect, it, vi } from 'vitest'
import type {
  AgentReadOptions,
  AgentReadResult
} from '../../../shared/agent-conversations/agent-conversation-contracts'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type {
  ClaudeStreamJsonConnection,
  ClaudeStreamJsonConnectionHandlers
} from '../../claude/claude-stream-json-connection'
import { ClaudeStructuredSessionAdapter } from '../../claude/structured/claude-structured-session-adapter'
import { CLAUDE_STRUCTURED_BASE_OPTIONS } from '../../claude/structured/launch/claude-structured-launch-resolution'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_THREAD as THREAD } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createOrchestrationRpcHarness } from '../rpc/methods/orchestration/rpc-test-harness'
import { RpcDispatcher } from '../rpc/dispatcher'
import { AGENT_CONVERSATION_METHODS } from '../rpc/methods/agent-conversations/agent-conversation-methods'

const SESSION = testOrcaSessionId('6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f')
const h = createOrchestrationRpcHarness()
let rig: QueuedMessageTestRig | undefined
let adapter: ClaudeStructuredSessionAdapter | undefined

afterEach(async () => {
  await adapter?.closeAll()
  adapter = undefined
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
  h.cleanup()
  vi.restoreAllMocks()
})

/** Real Claude adapter, journal and public RPC; only the external CLI's frames are scripted. */
async function chat() {
  let handlers: ClaudeStreamJsonConnectionHandlers = {}
  let tick = 1_800_000_000_000
  const dispatched = Promise.withResolvers<void>()
  adapter = new ClaudeStructuredSessionAdapter({
    now: () => tick,
    resolveLaunch: async () => ({
      pathToClaudeCodeExecutable: '/private-fixture/claude',
      options: { ...CLAUDE_STRUCTURED_BASE_OPTIONS, sessionId: THREAD },
      cwd: '/private-fixture/workspace',
      claudeConfigDir: '/private-fixture/claude-home',
      providerSessionId: THREAD,
      resumeLeafUuid: null,
      resumesTranscript: false,
      cliFlag: async () => 'supported',
      continuesChain: false
    }),
    onDispatchSettledLate: (settlement) => {
      void rig?.host.settleLateDispatch(settlement)
    },
    openConnection: async (_launch, callbacks) => {
      handlers = callbacks ?? {}
      let closed = false
      const connection: ClaudeStreamJsonConnection = {
        pid: 4242,
        spawned: Promise.resolve(),
        get closed() {
          return closed
        },
        exitVerdict: { root: 'live', tree: 'live' },
        send: async (message, beforeDispatch) => {
          await beforeDispatch?.()
          if (message.type === 'user') {
            queueMicrotask(() => {
              handlers.onMessage?.({ ...message, isReplay: true })
              dispatched.resolve()
            })
          }
        },
        close: async () => {
          closed = true
          connection.exitVerdict.root = 'exited'
          connection.exitVerdict.tree = 'exited'
          return true
        },
        interrupt: async () => {},
        cancelAsyncMessage: async () => false,
        setModel: async () => {},
        setPermissionMode: async () => {},
        applyFlagSettings: async () => {},
        stopTask: async () => {},
        backgroundTask: async () => false,
        supportedModels: async () => [],
        mcpServerStatus: async () => [],
        initializationResult: async () => ({ commands: [], models: [], account: {} }),
        getSettings: async () => ({}),
        getContextUsage: async () => ({
          categories: [],
          totalTokens: 0,
          maxTokens: 200_000,
          rawMaxTokens: 200_000,
          percentage: 0,
          model: 'claude-haiku-4-5-20251001',
          isAutoCompactEnabled: true,
          memoryFiles: [],
          mcpTools: [],
          agents: []
        }),
        renameSession: async () => {}
      }
      return connection
    }
  })
  const current = await createQueuedMessageTestRig({
    sessionId: SESSION,
    agent: 'claude',
    hostDeps: { adapter }
  })
  rig = current
  setStructuredAgentSessionHost(current.host)
  const { runtime } = h.setup(false)
  vi.spyOn(runtime.bots, 'list').mockReturnValue([])
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  const rpc = new RpcDispatcher({ runtime, methods: AGENT_CONVERSATION_METHODS })
  expect(await current.send('Audit the gateway').result).toMatchObject({ ok: true })
  await dispatched.promise
  await current.host.history({ sessionId: SESSION, direction: 'tail' })
  return {
    emit: async (at: number, message: Record<string, unknown>) => {
      tick = at
      handlers.onMessage?.({ session_id: THREAD, parent_tool_use_id: null, ...message })
      await current.host.history({ sessionId: SESSION, direction: 'tail' })
    },
    read: async (options: AgentReadOptions = {}): Promise<AgentReadResult> => {
      const response = await rpc.dispatch({
        id: 'read-tools',
        authToken: 'test-token',
        method: 'agent.read',
        params: { id: `orca_session_id:${SESSION}`, limit: 1, ...options }
      })
      if (!response.ok) {
        throw new Error(`${response.error.code}: ${response.error.message}`)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dispatcher executed agent.read.
      return response.result as AgentReadResult
    }
  }
}

const call = (id: string, input: unknown) => ({
  type: 'assistant',
  uuid: `assistant-${id}`,
  message: {
    role: 'assistant',
    content: [{ type: 'tool_use', id, name: 'mcp__audit__check', input }]
  }
})
const result = (id: string, output: string) => ({
  type: 'user',
  uuid: `result-${id}`,
  message: {
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: id, content: output, is_error: true }]
  }
})

it('exports bounded tool evidence and its actual receipt span through agent.read', async () => {
  const current = await chat()
  await current.emit(1_800_000_000_100, call('gateway-1', { query: 'status' }))
  expect((await current.read({ timings: true })).entries).toEqual([
    {
      kind: 'tool',
      name: 'mcp__audit__check',
      state: 'running',
      callId: 'gateway-1',
      timing: { source: 'host-observed', startedAt: 1_800_000_000_100 }
    }
  ])
  await current.emit(1_800_000_000_350, result('gateway-1', 'gateway timed out'))
  const detailed = await current.read({ includeToolDetails: true, timings: true })
  expect(detailed.included).toEqual({ toolDetails: true, timings: true })
  expect(detailed.entries).toEqual([
    {
      kind: 'tool',
      name: 'mcp__audit__check',
      state: 'failed',
      callId: 'gateway-1',
      details: {
        input: { query: 'status' },
        inputTruncated: false,
        output: { text: 'gateway timed out', truncated: false, byteLength: 17 }
      },
      timing: {
        source: 'host-observed',
        startedAt: 1_800_000_000_100,
        completedAt: 1_800_000_000_350,
        durationMs: 250
      }
    }
  ])
  expect((await current.read()).entries).toEqual([
    { kind: 'tool', name: 'mcp__audit__check', state: 'failed' }
  ])
  await current.emit(1_800_000_001_000, call('large', { query: '中'.repeat(8_000) }))
  await current.emit(1_800_000_001_200, result('large', '中'.repeat(8_000)))
  const bounded = await current.read({ includeToolDetails: true })
  expect(bounded.entries).toMatchObject([
    {
      kind: 'tool',
      callId: 'large',
      shortened: true,
      details: {
        inputTruncated: true,
        output: { text: '中'.repeat(5_461), byteLength: 24_000, truncated: true }
      }
    }
  ])
  expect(bounded.limited).toBe(true)
})

it('does not infer elapsed time from an unseen result or a backwards host clock', async () => {
  const current = await chat()
  await current.emit(1_800_000_001_000, result('unseen', 'old result'))
  expect((await current.read({ timings: true })).entries).toEqual([
    { kind: 'tool', name: 'tool', state: 'failed', callId: 'unseen' }
  ])
  await current.emit(1_800_000_002_000, call('clock-change', {}))
  await current.emit(1_800_000_001_000, result('clock-change', 'finished'))
  expect((await current.read({ timings: true })).entries).toEqual([
    {
      kind: 'tool',
      name: 'mcp__audit__check',
      state: 'failed',
      callId: 'clock-change',
      timing: { source: 'host-observed', startedAt: 1_800_000_002_000 }
    }
  ])
})
