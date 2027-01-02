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
  const reportedModels: string[] = []
  const adapter = new ClaudeStructuredSessionAdapter({
    now: () => tick,
    onEvent: (event) => {
      if (event.type === 'options-reported' && event.reportedOptions.model) {
        reportedModels.push(event.reportedOptions.model)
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
        getSettings: async () => ({}),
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
    reportedModels,
    sent,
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

it('reports the model of each turn sent with an alias once, before the turn ends', async () => {
  const h = openHarness()
  await h.startSession()
  const reportsDuringTurn = async (id: string, model: string, text = 'work') => {
    await h.adapter.dispatch({
      sessionId: 'chat-1',
      clientMessageId: id,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] },
      fence: 1,
      executionOptions: { model }
    })
    const init = { type: 'system', subtype: 'init', model: 'claude-opus-5-6' }
    h.reportedModels.length = 0
    h.emit(10_100, init)
    h.emit(10_110, init)
    const reported = [...h.reportedModels]
    h.finishTurn(String(h.sent.at(-1)?.uuid))
    return reported
  }

  expect(await reportsDuringTurn('first', 'opus')).toEqual(['claude-opus-5-6'])
  expect(await reportsDuringTurn('unchanged', 'opus')).toEqual(['claude-opus-5-6'])
  expect(await reportsDuringTurn('command', 'opus', '/model sonnet')).toEqual([])
  await reportsDuringTurn('full-id', 'claude-opus-5-6')
  expect(await reportsDuringTurn('same-full-id', 'claude-opus-5-6')).toEqual([])
})
