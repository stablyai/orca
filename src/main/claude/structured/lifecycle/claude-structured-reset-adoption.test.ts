import { describe, expect, it, vi } from 'vitest'
import { providerStartupFailureFact } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'
import type {
  ClaudeStreamJsonConnection,
  ClaudeStreamJsonConnectionHandlers
} from '../../claude-stream-json-connection'
import { ClaudeStructuredSessionAdapter } from '../claude-structured-session-adapter'
import type {
  ClaudeSession,
  ClaudeStructuredSessionAdapterDeps
} from '../claude-structured-session-state'
import { CLAUDE_STRUCTURED_BASE_OPTIONS } from '../launch/claude-structured-launch-resolution'
import { adoptClaudeSuccessor } from '../turns/claude-structured-resume-point'
import type { ClaudeStructuredSessionEvent } from './claude-structured-session-event'

const OLD = '00000000-0000-4000-8000-0000000000a1'
const NEW = '00000000-0000-4000-8000-0000000000b2'
const NEXT = '00000000-0000-4000-8000-0000000000c3'

// The CLI's /clear frames: no `parent_tool_use_id` on the reset or the successor's init.
const reset = (id: string) => ({
  type: 'conversation_reset',
  new_conversation_id: 'not-the-next-session-id',
  trigger: 'clear',
  session_id: id
})
const init = (id: string) => ({
  type: 'system',
  subtype: 'init',
  model: 'claude-sonnet-4-6',
  permissionMode: 'default',
  session_id: id
})
const result = (id: string, uuid: string) => ({
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: 'done',
  uuid,
  session_id: id,
  parent_tool_use_id: null
})

function openHarness(deps: Partial<ClaudeStructuredSessionAdapterDeps> = {}) {
  let handlers: ClaudeStreamJsonConnectionHandlers = {}
  const sent: Record<string, unknown>[] = []
  const events: ClaudeStructuredSessionEvent[] = []
  const startupFailure = vi.fn((): Error | undefined => undefined)
  const adapter = new ClaudeStructuredSessionAdapter({
    resolveLaunch: async () => ({
      pathToClaudeCodeExecutable: '/usr/local/bin/claude',
      options: { ...CLAUDE_STRUCTURED_BASE_OPTIONS, sessionId: OLD },
      cwd: '/tmp/claude-reset-adoption',
      claudeConfigDir: '/tmp/claude-reset-adoption-config',
      providerSessionId: OLD,
      resumeLeafUuid: null,
      resumesTranscript: false,
      cliFlag: async () => 'supported',
      continuesChain: false
    }),
    onEvent: (event) => events.push(event),
    openConnection: async (_launch, connectionHandlers) => {
      handlers = connectionHandlers ?? {}
      const connection: ClaudeStreamJsonConnection = {
        pid: 4244,
        spawned: Promise.resolve(),
        closed: false,
        exitVerdict: { root: 'live', tree: 'live' },
        startupFailure,
        send: async (message, beforeDispatch) => {
          await beforeDispatch?.()
          sent.push(message)
        },
        close: async () => true,
        interrupt: async () => undefined,
        cancelAsyncMessage: async () => false,
        setModel: async () => {},
        setPermissionMode: async () => {},
        applyFlagSettings: async () => {},
        stopTask: async () => {},
        backgroundTask: async () => false,
        supportedModels: async () => [],
        mcpServerStatus: async () => [],
        initializationResult: async () => ({
          commands: [],
          output_style: 'default',
          available_output_styles: ['default'],
          models: [],
          account: {}
        }),
        getSettings: async () => ({}),
        getContextUsage: async () => null,
        renameSession: async () => {}
      }
      return connection
    },
    ...deps
  })
  const start = async () => {
    const acquisition = await adapter.acquire({
      identity: {
        sessionId: 'chat-1',
        workspaceId: 'workspace-1',
        hostId: 'local',
        agent: 'claude',
        providerHandle: null
      },
      fence: 7,
      spawnToken: 'spawn-1'
    })
    handlers.onMessage?.({ ...init(OLD), parent_tool_use_id: null })
    return acquisition
  }
  const emit = (message: Record<string, unknown>) => handlers.onMessage?.(message)
  const accepted = (id: string) =>
    events.flatMap((event) =>
      event.type === 'message' && event.message.session_id === id ? [event.message] : []
    )
  return { adapter, handlers: () => handlers, sent, events, startupFailure, start, emit, accepted }
}

describe('Claude in-CLI reset adoption', () => {
  it('follows the observed /clear trace to the successor, whose turns and sends are then heard', async () => {
    const persistProviderFork = vi.fn(async () => 'forked' as const)
    const h = openHarness({ persistProviderFork })
    await h.start()

    h.emit(reset(OLD))
    h.emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [], session_id: OLD })
    h.emit(init(NEW))
    h.emit({ ...result(NEW, 'res-clear'), local_command: 'clear' })
    await h.adapter.drainPendingWrites()

    expect(h.accepted(NEW).map((message) => message.type)).toEqual(['system', 'result'])
    expect(persistProviderFork).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'chat-1',
      providerSessionId: NEW,
      predecessorId: OLD,
      fence: 7
    })

    await h.adapter.dispatch({
      sessionId: 'chat-1',
      clientMessageId: 'mail-1',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'mail' }] },
      fence: 7
    })
    const promptUuid = h.sent[0]?.uuid
    h.emit({
      type: 'user',
      uuid: promptUuid,
      isReplay: true,
      session_id: NEW,
      parent_tool_use_id: null,
      message: { role: 'user', content: [{ type: 'text', text: 'mail' }] }
    })
    const echo = h.events.find(
      (event) => event.type === 'message' && event.message.uuid === promptUuid
    )
    expect(echo).toMatchObject({ startsTurn: true, clientMessageId: 'mail-1' })
  })

  it('adopts only a root init that follows a root reset under the current id', async () => {
    const persistProviderFork = vi.fn(async () => 'forked' as const)
    const h = openHarness({ persistProviderFork })
    await h.start()

    // A foreign init with no reset.
    h.emit(init(NEW))
    // A child's reset, then a root reset of another session.
    h.emit({ ...reset(OLD), parent_tool_use_id: 'toolu_1' })
    h.emit(init(NEW))
    h.emit(reset(NEXT))
    h.emit(init(NEW))
    // A reset that ends in a result under the current id expires before the init.
    h.emit(reset(OLD))
    h.emit(result(OLD, 'res-old'))
    h.emit(init(NEW))
    // A SessionStart hook under the successor is not its init.
    h.emit(reset(OLD))
    h.emit({
      type: 'system',
      subtype: 'hook_started',
      hook_name: 'SessionStart:clear',
      session_id: NEW
    })
    await h.adapter.drainPendingWrites()
    expect(h.accepted(NEW)).toEqual([])
    expect(persistProviderFork).not.toHaveBeenCalled()

    h.emit(init(NEW))
    expect(h.accepted(NEW)).toHaveLength(1)
  })

  it('keeps the live Run on the successor after a refused fork, and writes no handle on close', async () => {
    const persistProviderFork = vi.fn(async () => 'refused' as const)
    const persistHandle = vi.fn(async () => {})
    const h = openHarness({ persistProviderFork, persistHandle })
    await h.start()

    h.emit(reset(OLD))
    h.emit(init(NEW))
    await h.adapter.drainPendingWrites()
    h.emit(reset(NEW))
    h.emit(init(NEXT))
    h.emit(result(NEXT, 'res-next'))
    await h.adapter.closeSession('chat-1')
    await h.adapter.drainPendingWrites()

    expect(h.accepted(NEXT).map((message) => message.type)).toEqual(['system', 'result'])
    expect(persistProviderFork).toHaveBeenCalledOnce()
    expect(persistHandle).not.toHaveBeenCalled()
    expect(h.events.some((event) => event.type === 'handle')).toBe(false)
  })

  it('retries a pending fork on close before writing the successor handle', async () => {
    const calls: string[] = []
    const persistProviderFork = vi
      .fn<NonNullable<ClaudeStructuredSessionAdapterDeps['persistProviderFork']>>()
      .mockRejectedValueOnce(new Error('journal write failed'))
      .mockImplementation(async ({ providerSessionId }) => {
        calls.push(`fork ${providerSessionId}`)
        return 'forked'
      })
    const persistHandle = vi.fn(async ({ providerSessionId }: { providerSessionId: string }) => {
      calls.push(`handle ${providerSessionId}`)
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const h = openHarness({ persistProviderFork, persistHandle })
    await h.start()

    h.emit(reset(OLD))
    h.emit(init(NEW))
    await h.adapter.drainPendingWrites()
    await h.adapter.closeSession('chat-1')
    await h.adapter.drainPendingWrites()
    warn.mockRestore()

    expect(calls).toEqual([`fork ${NEW}`, `handle ${NEW}`])
    expect(h.events).toContainEqual(
      expect.objectContaining({ type: 'handle', providerSessionId: NEW, fence: 7 })
    )
  })

  it("keeps an opened turn-less exit's startup-failure classification after its final handle write", async () => {
    const h = openHarness({ persistHandle: async () => {} })
    const acquisition = await h.start()
    await h.adapter.open({
      sessionId: 'chat-1',
      fence: 7,
      acquisitionGeneration: acquisition.acquisitionGeneration,
      signal: new AbortController().signal
    })
    const refusal = new Error('Claude refused its settings')
    h.startupFailure.mockReturnValue(refusal)

    h.handlers().onExit?.(new Error('claude exited with code 1'))
    await h.adapter.drainPendingWrites()

    expect(h.events.find((event) => event.type === 'ended')).toMatchObject({
      failure: providerStartupFailureFact(refusal)
    })
  })
})

it('persists an adopted fork when no background-write tracker is given', async () => {
  const persistProviderFork = vi.fn(async () => 'forked' as const)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: adoption reads and writes only these handle fields.
  const session = {
    providerSessionId: OLD,
    leafUuid: 'leaf-1',
    turnEndLeafUuid: 'leaf-1',
    fence: 3
  } as unknown as ClaudeSession

  adoptClaudeSuccessor('chat-1', session, NEW, { persistProviderFork })
  await session.resumePointWrite?.settled

  expect(session.providerSessionId).toBe(NEW)
  expect(persistProviderFork).toHaveBeenCalledExactlyOnceWith({
    sessionId: 'chat-1',
    providerSessionId: NEW,
    predecessorId: OLD,
    fence: 3
  })
  expect(session.providerTransitions).toEqual([])
})
