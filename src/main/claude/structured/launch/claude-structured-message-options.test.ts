import { describe, expect, it, vi } from 'vitest'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionOptionsReplacement } from '#shared/agent-session/options/protocol/agent-session-options-replacement'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { applyStructuredAgentSessionLaunchOptionsBatch } from '../../../native-chat/agent-session-wire/options/structured-agent-session-launch-options'
import {
  type AtRestAgentSessionOptionsReplacement,
  replaceAgentSessionRecordOptions,
  replaceAtRestAgentSessionOptionsBatch
} from '../../../runtime/agent-session/records/agent-session-record-options'
import type {
  ClaudeStreamJsonConnection,
  ClaudeStreamJsonConnectionHandlers
} from '../../claude-stream-json-connection'
import { CLAUDE_STRUCTURED_AGENT } from '../claude-structured-agent-definition'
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
  const adapter = new ClaudeStructuredSessionAdapter({
    now: () => tick,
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

  it('writes the announced Claude default to a live process still on the previous model after a clear', async () => {
    const old = { model: 'claude-haiku-5-5', effort: 'low' }
    const lease = agentSessionLeaseFixture({
      sessionId: 'chat-1',
      claimStatus: 'released',
      ownerProcess: null
    })
    const records = new Map<string, AgentSessionRecord>([
      ['chat-1', { ...agentSessionRecordFixture(lease), provider: 'claude', options: old }]
    ])
    const catalog = {
      origin: 'probe' as const,
      fetchedAt: 1,
      models: [
        {
          id: 'claude-opus-5-6',
          label: 'Opus 5.6',
          isDefault: true,
          defaultEffort: 'high',
          declaredDefaultEffort: 'high',
          efforts: ['low', 'high'].map((value) => ({ value, label: value }))
        }
      ]
    }
    const host = {
      deps: {
        store: {
          deletedChats: { hasSession: () => false },
          isSessionUnreadable: () => false,
          getConversation: (id: string) => records.get(id),
          getRecord: (id: string) => records.get(id) ?? null,
          replaceSessionOptions: async (patch: AgentSessionOptionsReplacement) => {
            const next = replaceAgentSessionRecordOptions(records.get(patch.sessionId)!, patch)
            records.set(patch.sessionId, next)
            return next
          },
          replaceAtRestOptions: async (batch: AtRestAgentSessionOptionsReplacement[]) =>
            replaceAtRestAgentSessionOptionsBatch(records, batch)
        },
        adapter: {},
        agents: { definition: () => CLAUDE_STRUCTURED_AGENT },
        logger: { warn: () => {}, error: () => {} },
        launchAccountHome: async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: '/fixture/claude' }),
        modelCatalog: {
          prepareSaved: async () => catalog,
          read: async () => catalog
        }
      },
      sessions: new Map(),
      startFlights: new Map(),
      serialize: <T>(_id: string, fn: () => Promise<T>) => fn(),
      now: () => 42,
      publishRecordNotes: () => {}
    }
    type Host = Parameters<typeof applyStructuredAgentSessionLaunchOptionsBatch>[0]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host context for launch-options sync.
    await applyStructuredAgentSessionLaunchOptionsBatch(host as unknown as Host, ['chat-1'], {
      provider: 'claude',
      editedKeys: ['model'],
      options: {},
      previousOptions: old,
      changedBy: { at: 42, via: 'settings' }
    })
    const record = records.get('chat-1')!
    expect.soft(record.options).toEqual({ model: 'claude-opus-5-6', effort: 'high' })
    expect
      .soft(record.pendingModelChange)
      .toMatchObject({ toModel: 'claude-opus-5-6', toModelLabel: 'Opus 5.6' })

    const h = openHarness()
    await h.startSession()
    const firstUuid = await h.startFirstTurn()
    h.finishTurn(firstUuid)
    const outcome = await h.adapter.dispatch({
      sessionId: 'chat-1',
      clientMessageId: 'after-clear',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'next turn' }] },
      executionOptions: record.options,
      fence: 1
    })
    expect.soft(outcome.state).toBe('admitted')
    expect.soft(h.setModel.mock.calls.map(([model]) => model)).toEqual(['claude-opus-5-6'])
    expect
      .soft(h.applyFlagSettings.mock.calls.map(([settings]) => settings))
      .toEqual([{ effortLevel: 'high' }])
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
