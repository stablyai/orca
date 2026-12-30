import { describe, expect, it, vi } from 'vitest'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type {
  ClaudeStreamJsonConnection,
  ClaudeStreamJsonConnectionHandlers
} from '../../claude-stream-json-connection'
import { ClaudeStructuredSessionAdapter } from '../claude-structured-session-adapter'
import { ClaudeMcpSkills } from '../mcp-skills/claude-mcp-skills'
import { CLAUDE_STRUCTURED_BASE_OPTIONS } from './claude-structured-launch-resolution'

const SESSION = '00000000-0000-4000-8000-00000000c1a2'
const ROOT = { session_id: SESSION, parent_tool_use_id: null }

function openHarness(overrides: Partial<ClaudeStreamJsonConnection> = {}) {
  let handlers: ClaudeStreamJsonConnectionHandlers = {}
  const sent: Record<string, unknown>[] = []
  const reported: string[] = []
  const getSettings = vi.fn(async (): Promise<Record<string, unknown>> => ({}))
  const setModel = vi.fn(async (_model?: string) => {})
  const setPermissionMode = vi.fn(async (_mode: string) => {})
  const applyFlagSettings = vi.fn(async (_settings: Record<string, unknown>) => {})
  const backgroundTask = vi.fn(async (_taskId: string) => false)

  const sink: StructuredAgentSessionEventSink = {
    appendItem: () => {},
    appendTombstone: () => {},
    publish: () => {}
  }

  let tick = 10_000
  const adapter = new ClaudeStructuredSessionAdapter({
    now: () => tick,
    onEvent: (event) => {
      if (event.type === 'options-reported' && event.reportedModel) {
        reported.push(event.reportedModel)
      }
    },
    resolveLaunch: async () => ({
      pathToClaudeCodeExecutable: '/usr/local/bin/claude',
      options: { ...CLAUDE_STRUCTURED_BASE_OPTIONS, sessionId: SESSION },
      cwd: '/tmp/claude-mail-options',
      claudeConfigDir: '/tmp/claude-mail-options-config',
      providerSessionId: SESSION,
      resumeLeafUuid: null,
      resumesTranscript: false,
      cliFlag: async () => 'supported',
      continuesChain: false
    }),
    openConnection: async (_launch, connectionHandlers) => {
      handlers = connectionHandlers ?? {}
      const connection: ClaudeStreamJsonConnection = {
        pid: 4243,
        spawned: Promise.resolve(),
        closed: false,
        exitVerdict: { root: 'live', tree: 'live' },
        send: async (message, beforeDispatch) => {
          if (beforeDispatch) {
            await beforeDispatch()
          }
          sent.push(message)
        },
        close: async () => true,
        interrupt: async () => undefined,
        cancelAsyncMessage: async () => false,
        setModel,
        setPermissionMode,
        applyFlagSettings,
        stopTask: async () => {},
        backgroundTask,
        supportedModels: async () => [],
        mcpServerStatus: async () => [],
        initializationResult: async () => ({
          commands: [],
          output_style: 'default',
          available_output_styles: ['default'],
          models: [],
          account: {}
        }),
        getSettings,
        getContextUsage: async () => ({
          categories: [],
          totalTokens: 0,
          maxTokens: 200_000,
          rawMaxTokens: 200_000,
          percentage: 0,
          model: 'claude-sonnet-4-6',
          isAutoCompactEnabled: true,
          memoryFiles: [],
          mcpTools: [],
          agents: []
        }),
        renameSession: async () => {},
        ...overrides
      }
      return connection
    }
  })

  const emit = (at: number, message: Record<string, unknown>) => {
    tick = at
    handlers.onMessage?.({ ...ROOT, ...message })
  }

  const startSession = async () => {
    await adapter.acquire({
      identity: {
        sessionId: 'chat-1',
        workspaceId: 'workspace-1',
        hostId: 'local',
        agent: 'claude',
        providerHandle: null
      },
      fence: 1,
      spawnToken: 'spawn-1',
      events: sink
    })
  }

  const startFirstTurn = async (options?: { echoed?: boolean; foregroundToolUseId?: string }) => {
    await adapter.dispatch({
      sessionId: 'chat-1',
      clientMessageId: 'client-1',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'initial turn' }] },
      fence: 1
    })
    const promptUuid = sent[0]?.uuid
    if (typeof promptUuid !== 'string') {
      throw new Error('expected dispatched message to include a uuid')
    }
    emit(10_100, {
      type: 'system',
      subtype: 'session_state_changed',
      state: 'running',
      uuid: 'st-1'
    })
    emit(10_110, {
      type: 'command_lifecycle',
      command_uuid: promptUuid,
      state: 'started',
      uuid: 'lc-1'
    })
    emit(10_120, {
      type: 'system',
      subtype: 'init',
      model: 'claude-sonnet-4-6',
      permissionMode: 'default',
      uuid: 'init-1'
    })
    if (options?.echoed !== false) {
      emit(10_130, {
        type: 'user',
        uuid: promptUuid,
        isReplay: true,
        message: { role: 'user', content: [{ type: 'text', text: 'initial turn' }] }
      })
    }
    if (options?.foregroundToolUseId) {
      emit(10_140, {
        type: 'system',
        subtype: 'task_started',
        task_id: 'task-1',
        tool_use_id: options.foregroundToolUseId,
        description: 'running command',
        task_type: 'local_bash',
        uuid: 'task-start-1'
      })
    }
    return promptUuid
  }

  const finishTurn = (promptUuid: string) => {
    emit(10_200, {
      type: 'result',
      subtype: 'success',
      is_error: false,
      terminal_reason: 'completed',
      num_turns: 1,
      result: 'done',
      uuid: 'res-1',
      user_message_uuid: promptUuid
    })
    emit(10_210, {
      type: 'command_lifecycle',
      command_uuid: promptUuid,
      state: 'completed',
      uuid: 'lc-2'
    })
    emit(10_220, {
      type: 'system',
      subtype: 'session_state_changed',
      state: 'idle',
      uuid: 'st-2'
    })
  }

  return {
    adapter,
    sent,
    reported,
    getSettings,
    setModel,
    setPermissionMode,
    applyFlagSettings,
    backgroundTask,
    emit,
    startSession,
    startFirstTurn,
    finishTurn
  }
}

describe('dispatchClaudeMessage session-resetting slash commands', () => {
  const dispatchText = (h: ReturnType<typeof openHarness>, id: string, text: string) =>
    h.adapter.dispatch({
      sessionId: 'chat-1',
      clientMessageId: id,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] },
      fence: 1
    })

  it('rejects /clear, /reset, and /new before writing to Claude, and still delivers later messages', async () => {
    const h = openHarness()
    await h.startSession()

    for (const [index, text] of [
      '/clear',
      '/clear extra',
      '/clear\nfollow-up',
      '/reset',
      '/reset now',
      '/new',
      '/new topic'
    ].entries()) {
      expect(await dispatchText(h, `reset-${index}`, text)).toMatchObject({
        state: 'rejected',
        rejection: { kind: 'commandUnavailable' }
      })
    }
    expect(h.sent).toHaveLength(0)

    // Case-sensitive, leading-whitespace, and non-command variants still reach Claude normally.
    for (const [index, text] of [
      '/CLEAR',
      ' /clear',
      '/clearx',
      'please explain /clear'
    ].entries()) {
      expect((await dispatchText(h, `allowed-${index}`, text)).state).toBe('admitted')
    }
    expect(h.sent).toHaveLength(4)
  })
})

it('checks MCP skills against the latest root plugin list when a SessionStart hook frame came first', async () => {
  using refresh = vi.spyOn(ClaudeMcpSkills.prototype, 'refresh').mockResolvedValue(false)
  const h = openHarness({
    mcp: {
      status: async () => [],
      readResource: vi.fn(),
      callTool: vi.fn(),
      reconnect: vi.fn(),
      toggle: vi.fn(),
      authenticate: vi.fn(),
      submitOAuthCallbackUrl: vi.fn()
    }
  })
  const init = { type: 'system', subtype: 'init', claude_code_version: '2.1.248' }
  await h.startSession()
  h.emit(10_010, {
    type: 'system',
    subtype: 'hook_started',
    hook_name: 'SessionStart:startup',
    claude_code_version: '2.1.248'
  })
  h.emit(10_020, { ...init, plugins: [{ name: 'kit', path: '/root' }] })
  h.emit(10_030, { ...init, plugins: [{ name: 'kit', path: '/later' }] })
  h.emit(10_040, {
    ...init,
    parent_tool_use_id: 'child',
    plugins: [{ name: 'kit', path: '/child' }]
  })

  await h.adapter.refreshCommands('chat-1')

  expect(refresh.mock.lastCall?.[0].launch?.plugins).toEqual([{ name: 'kit', path: '/later' }])
})

async function openAfterFirstTurn() {
  const h = openHarness()
  await h.startSession()
  const send = async (id: string, executionOptions: { model: string; effort?: string }) => {
    h.reported.length = 0
    return h.adapter.dispatch({
      sessionId: 'chat-1',
      clientMessageId: id,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: id }] },
      fence: 1,
      executionOptions
    })
  }
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
  const init = (model: string) =>
    h.emit(20_000, { type: 'system', subtype: 'init', model, permissionMode: 'default' })
  h.finishTurn(await h.startFirstTurn())
  await settle()
  expect(h.reported.at(0)).toBe('claude-sonnet-4-6')
  return { h, send, settle, init }
}

it('withdraws the reported model once Claude accepts a switch, until Claude names one again', async () => {
  const { h, send, settle, init } = await openAfterFirstTurn()

  h.setModel.mockRejectedValueOnce(new Error('refused'))
  expect((await send('refused', { model: 'opus' })).state).toBe('rejected')
  expect(h.reported).toEqual([])

  h.applyFlagSettings.mockImplementationOnce(async () => {
    h.reported.push('effort write')
    throw new Error('effort refused')
  })
  expect((await send('late failure', { model: 'opus', effort: 'high' })).state).toBe('rejected')
  await settle()
  expect(h.reported.toSorted()).toEqual(['default', 'effort write'])

  expect((await send('unchanged', { model: 'opus' })).state).toBe('admitted')
  expect(h.reported).toEqual([])
  init('claude-sonnet-4-6')
  expect(h.reported).toEqual(['claude-sonnet-4-6'])

  h.emit(20_010, {
    type: 'system',
    subtype: 'model_refusal_fallback',
    fallback_model: 'claude-haiku-4-5',
    original_model: 'claude-sonnet-4-6'
  })
  expect(h.reported.at(-1)).toBe('claude-haiku-4-5')
  h.finishTurn(String(h.sent.at(-1)?.uuid))
  await settle()
  expect(h.reported.at(-1)).toBe('claude-haiku-4-5')

  const pick = async (value: string) => {
    h.reported.length = 0
    await h.adapter.setOption({ sessionId: 'chat-1', fence: 1, key: 'model', value })
    await settle()
    return h.reported
  }
  expect(await pick('claude-haiku-4-5')).toEqual([])
  expect(await pick('sonnet')).toEqual(['default'])
  // The settings read after an effort write proves the model before Claude's frame names it.
  h.getSettings.mockResolvedValueOnce({ applied: { model: 'claude-sonnet-4-6', effort: 'high' } })
  await h.adapter.setOption({ sessionId: 'chat-1', fence: 1, key: 'effort', value: 'high' })
  await settle()
  init('claude-sonnet-4-6')
  expect(h.reported).toEqual(['default', 'claude-sonnet-4-6'])
  h.setModel.mockImplementationOnce(async () => void h.adapter.closeSession('chat-1'))
  expect(await pick('opus')).toEqual([])
})

it("shows the model Claude's settings name after a switch, never a late or older answer", async () => {
  const { h, send, settle, init } = await openAfterFirstTurn()
  const runs = (model: string) => ({ applied: { model } })
  h.getSettings.mockClear()

  expect((await send('same', { model: 'claude-sonnet-4-6' })).state).toBe('admitted')
  expect(h.getSettings).not.toHaveBeenCalled()
  h.finishTurn(String(h.sent.at(-1)?.uuid))
  await settle()

  h.getSettings.mockResolvedValueOnce(runs('claude-sonnet-4-6'))
  expect((await send('alias', { model: 'sonnet' })).state).toBe('admitted')
  await settle()
  expect(h.reported).toEqual([])
  h.finishTurn(String(h.sent.at(-1)?.uuid))
  await settle()

  const unanswered = Promise.withResolvers<Record<string, unknown>>()
  h.getSettings.mockReturnValueOnce(unanswered.promise)
  expect((await send('newer version', { model: 'opus' })).state).toBe('admitted')
  expect(h.reported).toEqual([])
  unanswered.resolve(runs('claude-opus-5-5[1m]'))
  await settle()
  expect(h.reported).toEqual(['claude-opus-5-5[1m]'])

  const pick = (value: string) =>
    h.adapter.setOption({ sessionId: 'chat-1', fence: 1, key: 'model', value })
  h.reported.length = 0
  const older = Promise.withResolvers<Record<string, unknown>>()
  h.getSettings.mockReturnValueOnce(older.promise)
  await pick('sonnet')
  h.getSettings.mockRejectedValueOnce(new Error('timed out'))
  await pick('haiku')
  await settle()
  older.resolve(runs('claude-sonnet-4-6'))
  await settle()
  expect(h.reported).toEqual(['default'])

  h.reported.length = 0
  const outrun = Promise.withResolvers<Record<string, unknown>>()
  h.getSettings.mockReturnValueOnce(outrun.promise)
  await pick('opus')
  init('claude-opus-5-5')
  outrun.reject(new Error('timed out'))
  await settle()
  expect(h.reported).toEqual(['claude-opus-5-5'])

  h.emit(20_010, {
    type: 'system',
    subtype: 'model_refusal_fallback',
    fallback_model: 'claude-haiku-4-5',
    original_model: 'claude-opus-5-5'
  })
  h.reported.length = 0
  h.getSettings.mockResolvedValueOnce(runs('claude-opus-5-5'))
  await pick('opus')
  await settle()
  expect(h.reported).toEqual(['claude-opus-5-5'])

  h.reported.length = 0
  h.getSettings.mockImplementationOnce(async () => {
    void h.adapter.closeSession('chat-1')
    return runs('claude-haiku-4-5')
  })
  await pick('haiku')
  await settle()
  expect(h.reported).toEqual([])
})
