import { setImmediate as answered } from 'node:timers/promises'
import { describe, expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type {
  ClaudeStreamJsonConnection,
  ClaudeStreamJsonConnectionHandlers
} from '../../claude-stream-json-connection'
import { ClaudeStructuredSessionAdapter } from '../claude-structured-session-adapter'
import { CLAUDE_EFFORT_FLAG } from '../../cli-capabilities/claude-cli-flag-support'
import { CLAUDE_STRUCTURED_BASE_OPTIONS } from './claude-structured-launch-resolution'

const SESSION = '00000000-0000-4000-8000-00000000c1a2'
const ROOT = { session_id: SESSION, parent_tool_use_id: null }

const MAIL_NOTICE_BODY: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'New agent mail arrived.' }],
  from: {
    kind: 'agent',
    senders: [],
    orchestration: {
      message: 'mail-notice',
      mailbox: 'bot-home',
      dispatchId: null,
      messages: []
    }
  }
}

const EXECUTION_OPTIONS = {
  model: 'claude-opus-4-6',
  effort: 'high',
  fastMode: 'true',
  interactionMode: 'plan'
} as const

/** Claude's settings.json as it starts, and whether its model and workflows can run Ultracode. */
type FakeClaude = { settingsUltracode?: boolean; available: boolean; effortFlag?: 'unknown' }

function openHarness(claude?: FakeClaude) {
  let handlers: ClaudeStreamJsonConnectionHandlers = {}
  const sent: Record<string, unknown>[] = []
  const live = { effort: 'xhigh', ultracode: claude?.settingsUltracode === true }
  const promptsRanWith: { effort: string; ultracode: boolean }[] = []
  const setModel = vi.fn(async (_model?: string) => {})
  const setPermissionMode = vi.fn(async (_mode: string) => {})
  const applyFlagSettings = vi.fn(async (settings: Record<string, unknown>) => {
    const effort = String(settings.effortLevel ?? live.effort)
    // Claude's own rule: an effort change that does not name Ultracode turns it off.
    live.ultracode =
      settings.ultracode === undefined
        ? live.ultracode && effort === live.effort
        : settings.ultracode === true
    live.effort = effort
  })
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
      cliFlag: async (flag) =>
        flag === CLAUDE_EFFORT_FLAG ? (claude?.effortFlag ?? 'supported') : 'supported',
      continuesChain: false
    }),
    openConnection: async (launch, connectionHandlers) => {
      handlers = connectionHandlers ?? {}
      live.effort = launch.options.effort ?? live.effort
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
          promptsRanWith.push({
            effort: live.effort,
            ultracode: live.ultracode && claude?.available === true
          })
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
        getSettings: async () => {
          if (!claude) {
            return {}
          }
          await answered()
          return {
            applied: {
              effort: live.effort,
              ultracode: live.ultracode && claude.available,
              ultracodeRequested: live.ultracode,
              ultracodeAvailable: claude.available
            }
          }
        },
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
        renameSession: async () => {}
      }
      return connection
    }
  })

  const emit = (at: number, message: Record<string, unknown>) => {
    tick = at
    handlers.onMessage?.({ ...ROOT, ...message })
  }

  const startSession = async (options?: Record<string, string>) => {
    const { acquisitionGeneration } = await adapter.acquire({
      ...(options ? { options } : {}),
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
    if (claude) {
      const signal = new AbortController().signal
      await adapter.open({ sessionId: 'chat-1', fence: 1, acquisitionGeneration, signal })
    }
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
    promptsRanWith,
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

describe('dispatchClaudeMessage mail-notice option handling', () => {
  it('applies executionOptions on an idle mail-notice wake', async () => {
    const h = openHarness()
    await h.startSession()
    const promptUuid = await h.startFirstTurn()
    h.finishTurn(promptUuid)

    await h.adapter.dispatch({
      sessionId: 'chat-1',
      clientMessageId: 'mail-1',
      body: MAIL_NOTICE_BODY,
      executionOptions: EXECUTION_OPTIONS,
      fence: 1
    })

    expect(h.setModel).toHaveBeenCalledWith('claude-opus-4-6', expect.any(Object))
    expect(h.applyFlagSettings).toHaveBeenCalledWith({ effortLevel: 'high' }, expect.any(Object))
    expect(h.applyFlagSettings).toHaveBeenCalledWith({ fastMode: true }, expect.any(Object))
    expect(h.setPermissionMode).toHaveBeenCalledWith('plan', expect.any(Object))
  })

  it('skips executionOptions and does not steer foreground work when a turn is active', async () => {
    const h = openHarness()
    await h.startSession()
    await h.startFirstTurn({ foregroundToolUseId: 'toolu_fg_1' })

    await h.adapter.dispatch({
      sessionId: 'chat-1',
      clientMessageId: 'mail-busy',
      body: MAIL_NOTICE_BODY,
      executionOptions: EXECUTION_OPTIONS,
      fence: 1
    })

    expect(h.setModel).not.toHaveBeenCalled()
    expect(h.applyFlagSettings).not.toHaveBeenCalled()
    expect(h.setPermissionMode).not.toHaveBeenCalled()
    expect(h.backgroundTask).not.toHaveBeenCalled()
    expect(h.sent[1]).not.toHaveProperty('priority', 'now')
  })

  it('skips executionOptions on a mail-notice while a started send has not echoed yet', async () => {
    const h = openHarness()
    await h.startSession()
    await h.startFirstTurn({ echoed: false })

    await h.adapter.dispatch({
      sessionId: 'chat-1',
      clientMessageId: 'mail-unechoed',
      body: MAIL_NOTICE_BODY,
      executionOptions: EXECUTION_OPTIONS,
      fence: 1
    })

    expect(h.setModel).not.toHaveBeenCalled()
    expect(h.applyFlagSettings).not.toHaveBeenCalled()
    expect(h.setPermissionMode).not.toHaveBeenCalled()
  })
})

describe('dispatchClaudeMessage Ultracode', () => {
  type Harness = ReturnType<typeof openHarness>
  const dispatch = (h: Harness, id: string, executionOptions: Record<string, string>) =>
    h.adapter.dispatch({
      sessionId: 'chat-1',
      clientMessageId: id,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: id }] },
      executionOptions,
      fence: 1
    })
  const finishFirstTurn = (h: Harness) => {
    const uuid = String(h.sent[0]?.uuid)
    const message = { role: 'user', content: [{ type: 'text', text: 'first' }] }
    h.emit(10_100, { type: 'user', uuid, isReplay: true, message })
    h.finishTurn(uuid)
  }

  it('is on beside the chosen effort when the first prompt reaches Claude', async () => {
    for (const effortFlag of [undefined, 'unknown'] as const) {
      const h = openHarness({ available: true, effortFlag })
      const saved = { effort: 'max', ultracode: 'true' }
      await h.startSession(saved)
      expect(await dispatch(h, 'first', saved)).toMatchObject({
        state: 'admitted',
        ranOptions: { effort: 'max', ultracode: 'true' }
      })
      expect(h.promptsRanWith).toEqual([{ effort: 'max', ultracode: true }])
    }
  })

  it("keeps Ultracode on from Claude's own settings when Orca changes the effort", async () => {
    const h = openHarness({ settingsUltracode: true, available: true, effortFlag: 'unknown' })
    await h.startSession({ effort: 'medium' })
    expect(await dispatch(h, 'first', { effort: 'medium' })).toMatchObject({
      ranOptions: { ultracode: 'true' }
    })
    finishFirstTurn(h)
    await dispatch(h, 'second', { effort: 'low' })
    expect(h.promptsRanWith).toEqual([
      { effort: 'medium', ultracode: true },
      { effort: 'low', ultracode: true }
    ])
  })

  it("reports the Ultracode a first turn starts with when only Claude's settings asked for it", async () => {
    const h = openHarness({ settingsUltracode: true, available: true })
    await h.startSession()
    expect(await dispatch(h, 'first', {})).toMatchObject({ ranOptions: { ultracode: 'true' } })
  })

  it('turns off, and says so, with a pick away from the Ultracode effort those settings show', async () => {
    const h = openHarness({ settingsUltracode: true, available: true })
    await h.startSession()
    await dispatch(h, 'first', {})
    finishFirstTurn(h)
    expect(await dispatch(h, 'second', { effort: 'high' })).toMatchObject({
      ranOptions: { ultracode: 'false' }
    })
    expect(h.promptsRanWith).toEqual([
      { effort: 'xhigh', ultracode: true },
      { effort: 'high', ultracode: false }
    ])
  })

  it('is reported off where Claude accepts the switch but cannot run it', async () => {
    const h = openHarness({ available: false })
    const saved = { effort: 'high', ultracode: 'true' }
    await h.startSession(saved)
    expect(await dispatch(h, 'first', saved)).toMatchObject({
      state: 'admitted',
      ranOptions: { effort: 'high', ultracode: 'false' }
    })
  })
})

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

  it('admits a reset name only when descriptors list a user command of that name', async () => {
    const h = openHarness()
    await h.startSession()

    // Name arrays carry no builtin flag, so a listed `new` proves nothing yet.
    h.emit(10_010, { type: 'system', subtype: 'init', slash_commands: ['clear', 'new', 'reset'] })
    expect((await dispatchText(h, 'names-only', '/new')).state).toBe('rejected')

    h.emit(10_020, {
      type: 'system',
      subtype: 'commands_changed',
      commands: [
        { name: 'clear', builtin: true },
        { name: 'reset', builtin: true },
        { name: 'new', description: 'Start a feature branch' }
      ]
    })
    expect((await dispatchText(h, 'user-new', '/new topic')).state).toBe('admitted')
    expect((await dispatchText(h, 'builtin-clear', '/clear')).state).toBe('rejected')
    expect((await dispatchText(h, 'builtin-reset', '/reset')).state).toBe('rejected')
    expect(h.sent).toHaveLength(1)
  })
})

it('keeps the new Claude turn in front when a stale live batch arrives', async () => {
  const h = openHarness()
  await h.startSession()
  await h.startFirstTurn({ foregroundToolUseId: 'tool-b' })
  await expect(
    h.adapter.dispatch({
      sessionId: 'chat-1',
      clientMessageId: 'batch',
      fence: 1,
      liveTurnId: 'old-turn',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'batch' }] }
    })
  ).rejects.toMatchObject({ outcome: { rejection: { neverReachedAgent: true } } })
  expect(h.backgroundTask).not.toHaveBeenCalled()
  expect(h.sent).toHaveLength(1)
})
