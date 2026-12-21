import { describe, expect, it } from 'vitest'
import { readAgentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type {
  AgentJournalItemBody,
  AgentJournalTurnLifecycle
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { connectorReplyTurnOutcome } from '../../../../shared/agent-session/journal/journal-connector-reply-turn'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type {
  ClaudeStreamJsonConnection,
  ClaudeStreamJsonConnectionHandlers
} from '../../claude-stream-json-connection'
import { ClaudeStructuredSessionAdapter } from '../claude-structured-session-adapter'
import type { ClaudeLateDispatchOutcome } from '../claude-structured-dispatch-state'
import { CLAUDE_STRUCTURED_BASE_OPTIONS } from '../launch/claude-structured-launch-resolution'
import { observeClaudeCompaction } from '../turns/claude-structured-execution-observations'

const SESSION = '00000000-0000-4000-8000-00000000c1a1'

const root = { session_id: SESSION, parent_tool_use_id: null }

function sentUuid(message: Record<string, unknown> | undefined): string {
  if (typeof message?.uuid !== 'string') {
    throw new Error('expected dispatched Claude message to carry a string uuid')
  }
  return message.uuid
}

function openHarness(options?: { holdInterrupt?: boolean; gentleSteer?: boolean }) {
  let handlers: ClaudeStreamJsonConnectionHandlers = {}
  const sent: Record<string, unknown>[] = []
  const backgrounded: string[] = []
  const writes: { identity: AgentJournalItemIdentity; body: AgentJournalItemBody }[] = []
  const itemsById = new Map<string, AgentJournalItemBody>()
  const lateSettlements: ({ sessionId: string } & ClaudeLateDispatchOutcome)[] = []

  const sink: StructuredAgentSessionEventSink = {
    appendItem: (identity, body) => {
      writes.push({ identity, body })
      itemsById.set(agentJournalItemKey(identity), body)
    },
    appendTombstone: () => {},
    publish: () => {}
  }

  let tick = 10_000
  const adapter = new ClaudeStructuredSessionAdapter({
    now: () => tick,
    gentleSteer: () => options?.gentleSteer === true,
    onDispatchSettledLate: (settlement) => {
      lateSettlements.push(settlement)
    },
    resolveLaunch: async () => ({
      pathToClaudeCodeExecutable: '/usr/local/bin/claude',
      options: { ...CLAUDE_STRUCTURED_BASE_OPTIONS, sessionId: SESSION },
      cwd: '/tmp/claude-steer-handoff',
      claudeConfigDir: '/tmp/claude-steer-handoff-config',
      providerSessionId: SESSION,
      resumeLeafUuid: null,
      resumesTranscript: false,
      cliFlag: async () => 'supported',
      continuesChain: false
    }),
    openConnection: async (_launch, connectionHandlers) => {
      handlers = connectionHandlers ?? {}
      const connection: ClaudeStreamJsonConnection = {
        pid: 4242,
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
        interrupt: () =>
          options?.holdInterrupt ? new Promise(() => {}) : Promise.resolve(undefined),
        cancelAsyncMessage: async () => false,
        setModel: async () => {},
        setPermissionMode: async () => {},
        applyFlagSettings: async () => {},
        stopTask: async () => {},
        backgroundTask: async (toolUseId) => {
          backgrounded.push(toolUseId)
          return false
        },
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

  const emit = (at: number, message: Record<string, unknown>) => {
    tick = at
    handlers.onMessage?.({ ...root, ...message })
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

  const openFirstTurn = async (claudeCodeVersion: string | null = '2.1.339'): Promise<string> => {
    await adapter.dispatch({
      sessionId: 'chat-1',
      clientMessageId: 'client-1',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'merge it' }] },
      fence: 1
    })
    const promptUuid = sentUuid(sent[0])
    emit(10_747, {
      type: 'system',
      subtype: 'session_state_changed',
      state: 'running',
      uuid: 'st-1'
    })
    emit(10_750, {
      type: 'command_lifecycle',
      command_uuid: promptUuid,
      state: 'queued',
      uuid: 'lc-1'
    })
    emit(10_755, {
      type: 'command_lifecycle',
      command_uuid: promptUuid,
      state: 'started',
      uuid: 'lc-2'
    })
    emit(10_770, {
      type: 'system',
      subtype: 'init',
      model: 'claude-haiku-4-5-20251001',
      permissionMode: 'default',
      ...(claudeCodeVersion ? { claude_code_version: claudeCodeVersion } : {}),
      uuid: 'init-1'
    })
    emit(10_787, { type: 'system', subtype: 'status', status: 'requesting', uuid: 'status-1' })
    emit(11_872, {
      type: 'user',
      uuid: promptUuid,
      isReplay: true,
      message: { role: 'user', content: [{ type: 'text', text: 'merge it' }] }
    })
    emit(11_873, {
      type: 'stream_event',
      uuid: 'se-1',
      event: {
        type: 'message_start',
        message: {
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model: 'claude-haiku-4-5-20251001',
          content: []
        }
      }
    })
    emit(11_873, {
      type: 'stream_event',
      uuid: 'se-2',
      event: {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'thinking', thinking: '' }
      }
    })
    return promptUuid
  }

  const turnWrites = (): AgentJournalTurnLifecycle[] =>
    writes.flatMap((write) => {
      const turn = readAgentJournalTurn(write.body)
      return turn ? [turn] : []
    })

  const finalTurns = (): AgentJournalTurnLifecycle[] =>
    [...itemsById.values()].flatMap((body) => {
      const turn = readAgentJournalTurn(body)
      return turn ? [turn] : []
    })

  const failureKinds = (): (string | undefined)[] =>
    [...itemsById.values()].flatMap((body) =>
      body.kind === 'status' && body.tone === 'error'
        ? [readAgentSessionFailureFact('failure' in body ? body.failure : undefined)?.kind]
        : []
    )

  return {
    adapter,
    sent,
    backgrounded,
    emit,
    startSession,
    openFirstTurn,
    turnWrites,
    finalTurns,
    failureKinds,
    lateSettlements
  }
}

describe('Claude steer handoff when a steer aborts before assistant output', () => {
  it('replays Trial 1 frames as one steered turn instead of a cancelled stop', async () => {
    const h = openHarness()
    await h.startSession()
    const promptUuid = await h.openFirstTurn()

    await expect(
      h.adapter.dispatch({
        sessionId: 'chat-1',
        clientMessageId: 'client-2',
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'also fix coderabbit issues' }]
        },
        fence: 1
      })
    ).resolves.toMatchObject({ state: 'admitted' })
    const steerUuid = sentUuid(h.sent[1])
    expect(h.sent[1]).toMatchObject({ uuid: steerUuid, priority: 'now' })

    // Captured Trial 1 frames: steer aborts streaming before any assistant message is written.
    h.emit(11_980, {
      type: 'command_lifecycle',
      command_uuid: steerUuid,
      state: 'queued',
      uuid: 'lc-3'
    })
    h.emit(11_982, {
      type: 'stream_event',
      uuid: 'se-3',
      event: { type: 'content_block_stop', index: 0 }
    })
    h.emit(11_982, {
      type: 'stream_event',
      uuid: 'se-4',
      event: { type: 'message_delta', delta: { stop_reason: null } }
    })
    h.emit(11_982, {
      type: 'stream_event',
      uuid: 'se-5',
      event: { type: 'message_stop' }
    })
    h.emit(11_983, {
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      terminal_reason: 'aborted_streaming',
      duration_ms: 1233,
      num_turns: 1,
      uuid: 'res-1',
      user_message_uuid: promptUuid,
      errors: ['[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=null']
    })

    // Turn 1 must stay open across the steer-induced abort, never writing a cancellation.
    expect(h.turnWrites().some((turn) => turn.outcome === 'cancellation')).toBe(false)
    expect(h.finalTurns()).toHaveLength(1)
    expect(h.finalTurns()[0]).toMatchObject({ state: 'running' })

    h.emit(11_985, {
      type: 'command_lifecycle',
      command_uuid: promptUuid,
      state: 'cancelled',
      uuid: 'lc-4'
    })
    h.emit(11_986, {
      type: 'command_lifecycle',
      command_uuid: steerUuid,
      state: 'started',
      uuid: 'lc-5'
    })
    h.emit(11_990, {
      type: 'system',
      subtype: 'init',
      model: 'claude-haiku-4-5-20251001',
      permissionMode: 'default',
      uuid: 'init-2'
    })
    h.emit(11_997, { type: 'system', subtype: 'status', status: 'requesting', uuid: 'status-2' })
    h.emit(12_884, {
      type: 'user',
      uuid: steerUuid,
      isReplay: true,
      message: { role: 'user', content: [{ type: 'text', text: 'also fix coderabbit issues' }] }
    })
    h.emit(13_660, {
      type: 'assistant',
      uuid: 'asst-1',
      message: {
        id: 'msg_2',
        role: 'assistant',
        model: 'claude-haiku-4-5-20251001',
        content: [{ type: 'text', text: 'ALPHA' }]
      }
    })
    h.emit(13_666, {
      type: 'result',
      subtype: 'success',
      is_error: false,
      terminal_reason: 'completed',
      duration_ms: 1680,
      num_turns: 1,
      result: 'ALPHA',
      uuid: 'res-2',
      user_message_uuid: steerUuid
    })
    h.emit(13_667, {
      type: 'command_lifecycle',
      command_uuid: steerUuid,
      state: 'completed',
      uuid: 'lc-6'
    })
    h.emit(13_668, {
      type: 'system',
      subtype: 'session_state_changed',
      state: 'idle',
      uuid: 'st-2'
    })

    const turns = h.finalTurns()
    expect(turns).toHaveLength(1)
    expect(turns[0]).toMatchObject({ state: 'completed', outcome: 'success' })
    expect(h.turnWrites().some((turn) => turn.outcome === 'cancellation')).toBe(false)

    const steerSettlement = h.lateSettlements.find(
      (settlement) => settlement.clientMessageId === 'client-2'
    )
    expect(steerSettlement).toMatchObject({
      clientMessageId: 'client-2',
      answeredInTurn: { via: 'steer' }
    })

    expect(
      connectorReplyTurnOutcome({
        outcome: turns[0]!.outcome!,
        steered: turns[0]!.steered,
        prose: 'ALPHA',
        bot: true
      })
    ).toEqual({ outcome: 'answered', prose: 'ALPHA' })
  })

  it('still cancels a turn on a real user Stop that ends in idle', async () => {
    const h = openHarness()
    await h.startSession()
    const promptUuid = await h.openFirstTurn()

    h.emit(12_100, {
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      terminal_reason: 'aborted_streaming',
      duration_ms: 1200,
      num_turns: 1,
      uuid: 'res-stop',
      user_message_uuid: promptUuid
    })
    h.emit(12_105, {
      type: 'system',
      subtype: 'session_state_changed',
      state: 'idle',
      uuid: 'st-idle'
    })

    const turns = h.finalTurns()
    expect(turns).toHaveLength(1)
    expect(turns[0]).toMatchObject({ state: 'interrupted', outcome: 'cancellation' })
    expect(turns[0]!.steered).toBeUndefined()
    expect(
      connectorReplyTurnOutcome({
        outcome: turns[0]!.outcome!,
        steered: turns[0]!.steered,
        prose: '',
        bot: true
      })
    ).toEqual({ outcome: 'cancelled' })
  })

  it('still cancels a held steered turn if a Stop makes the session go idle before the steer runs', async () => {
    const h = openHarness()
    await h.startSession()
    const promptUuid = await h.openFirstTurn()

    await h.adapter.dispatch({
      sessionId: 'chat-1',
      clientMessageId: 'client-2',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'steer' }] },
      fence: 1
    })
    const steerUuid = sentUuid(h.sent[1])

    h.emit(11_983, {
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      terminal_reason: 'aborted_streaming',
      duration_ms: 1233,
      num_turns: 1,
      uuid: 'res-1',
      user_message_uuid: promptUuid
    })
    h.emit(11_990, {
      type: 'command_lifecycle',
      command_uuid: steerUuid,
      state: 'cancelled',
      uuid: 'lc-cancel-steer'
    })
    h.emit(12_000, {
      type: 'system',
      subtype: 'session_state_changed',
      state: 'idle',
      uuid: 'st-idle-after-stop'
    })

    const turns = h.finalTurns()
    expect(turns).toHaveLength(1)
    expect(turns[0]).toMatchObject({ state: 'interrupted', outcome: 'cancellation' })
    expect(turns[0]!.steered).toBeUndefined()
    expect(
      connectorReplyTurnOutcome({
        outcome: turns[0]!.outcome!,
        steered: turns[0]!.steered,
        prose: '',
        bot: true
      })
    ).toEqual({ outcome: 'cancelled' })
  })

  it('still reports notSignedIn when a 401 auth-retry interrupt lands while a steer waiter is queued', async () => {
    const h = openHarness({ holdInterrupt: true })
    await h.startSession()
    const promptUuid = await h.openFirstTurn()

    await h.adapter.dispatch({
      sessionId: 'chat-1',
      clientMessageId: 'client-2',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'steer' }] },
      fence: 1
    })

    // Attempt 3 of a 401 retry triggers Orca's auth-retry interrupt while the steer waiter is still live.
    h.emit(12_050, {
      type: 'system',
      subtype: 'api_retry',
      attempt: 3,
      max_retries: 10,
      error_status: 401,
      error: 'authentication_failed',
      uuid: 'retry-401'
    })
    h.emit(12_060, {
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      terminal_reason: 'aborted_streaming',
      duration_ms: 1250,
      num_turns: 1,
      uuid: 'res-auth',
      user_message_uuid: promptUuid
    })

    expect(h.failureKinds()).toEqual(['notSignedIn'])
    expect(h.finalTurns()).toHaveLength(1)
    expect(h.finalTurns()[0]).toMatchObject({ state: 'completed', outcome: 'failure' })
  })
})

describe('Claude steer during automatic compaction', () => {
  const steer = (h: ReturnType<typeof openHarness>, clientMessageId: string, text: string) =>
    h.adapter.dispatch({
      sessionId: 'chat-1',
      clientMessageId,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] },
      fence: 1
    })

  it('sends next so the compaction finishes and the steer joins the same turn', async () => {
    const h = openHarness()
    await h.startSession()
    const promptUuid = await h.openFirstTurn()
    h.emit(11_900, { type: 'system', subtype: 'status', status: 'requesting', uuid: 'status-2' })
    h.emit(11_910, { type: 'system', subtype: 'status', status: 'compacting', uuid: 'cs-1' })

    await expect(steer(h, 'client-2', 'also say BANANA')).resolves.toMatchObject({
      state: 'admitted'
    })
    const steerUuid = sentUuid(h.sent[1])
    // Captured from claude 2.1.339: `now` here fails the compaction with compact_error "aborted"
    // and the CLI starts it over; `next` waits for it and folds into the same request.
    expect(h.sent[1]).toMatchObject({ uuid: steerUuid, priority: 'next' })

    h.emit(12_910, {
      type: 'command_lifecycle',
      command_uuid: steerUuid,
      state: 'queued',
      uuid: 'lc-3'
    })
    h.emit(18_430, {
      type: 'system',
      subtype: 'status',
      status: null,
      compact_result: 'success',
      uuid: 'cs-2'
    })
    h.emit(18_430, {
      type: 'system',
      subtype: 'compact_boundary',
      uuid: 'cb-1',
      compact_metadata: { trigger: 'auto', pre_tokens: 45_880, post_tokens: 4_331 }
    })
    h.emit(18_431, {
      type: 'user',
      uuid: steerUuid,
      isReplay: true,
      message: { role: 'user', content: [{ type: 'text', text: 'also say BANANA' }] }
    })
    h.emit(18_431, {
      type: 'command_lifecycle',
      command_uuid: steerUuid,
      state: 'started',
      uuid: 'lc-4'
    })
    h.emit(18_432, {
      type: 'system',
      subtype: 'status',
      status: 'requesting',
      user_message_uuids: [promptUuid, steerUuid],
      uuid: 'status-3'
    })
    h.emit(19_180, {
      type: 'assistant',
      uuid: 'asst-1',
      message: {
        id: 'msg_2',
        role: 'assistant',
        model: 'claude-haiku-4-5-20251001',
        content: [{ type: 'text', text: 'DONE\nBANANA' }]
      }
    })
    h.emit(19_190, {
      type: 'command_lifecycle',
      command_uuid: steerUuid,
      state: 'completed',
      uuid: 'lc-5'
    })
    h.emit(19_190, {
      type: 'result',
      subtype: 'success',
      is_error: false,
      terminal_reason: 'completed',
      num_turns: 3,
      result: 'DONE\nBANANA',
      uuid: 'res-1',
      user_message_uuid: promptUuid,
      user_message_uuids: [promptUuid, steerUuid]
    })
    h.emit(19_191, {
      type: 'command_lifecycle',
      command_uuid: promptUuid,
      state: 'completed',
      uuid: 'lc-6'
    })
    h.emit(19_192, {
      type: 'system',
      subtype: 'session_state_changed',
      state: 'idle',
      uuid: 'st-2'
    })

    const turns = h.finalTurns()
    expect(turns).toHaveLength(1)
    expect(turns[0]).toMatchObject({ state: 'completed', outcome: 'success' })
    expect(
      h.lateSettlements.find((settlement) => settlement.clientMessageId === 'client-2')
    ).toMatchObject({ answeredInTurn: { via: 'steer' } })
  })

  it('steers with now again once Claude reports the compaction over', async () => {
    const h = openHarness()
    await h.startSession()
    await h.openFirstTurn()
    h.emit(11_910, { type: 'system', subtype: 'status', status: 'compacting', uuid: 'cs-1' })
    h.emit(11_911, {
      type: 'system',
      subtype: 'status',
      status: null,
      compact_result: 'failed',
      compact_error: 'too_few_groups',
      uuid: 'cs-2'
    })

    await steer(h, 'client-2', 'also say BANANA')
    expect(h.sent[1]).toMatchObject({ priority: 'now' })
  })

  it('steers with now on a CLI that holds a next message until the step after compaction', async () => {
    const h = openHarness()
    await h.startSession()
    // Captured from claude 2.1.337: a `next` sent while compacting waits for that step's tools.
    await h.openFirstTurn('2.1.337')
    h.emit(11_910, { type: 'system', subtype: 'status', status: 'compacting', uuid: 'cs-1' })

    await steer(h, 'client-2', 'also say BANANA')
    expect(h.sent[1]).toMatchObject({ priority: 'now' })
  })

  it('steers with now when Claude names no CLI version', async () => {
    const h = openHarness()
    await h.startSession()
    await h.openFirstTurn(null)
    h.emit(11_910, { type: 'system', subtype: 'status', status: 'compacting', uuid: 'cs-1' })

    await steer(h, 'client-2', 'also say BANANA')
    expect(h.sent[1]).toMatchObject({ priority: 'now' })
  })

  it('steers with now while only a subagent compacts', async () => {
    const h = openHarness()
    await h.startSession()
    await h.openFirstTurn()
    h.emit(11_910, {
      type: 'system',
      subtype: 'status',
      status: 'compacting',
      parent_tool_use_id: 'toolu_agent_1',
      uuid: 'cs-1'
    })

    await steer(h, 'client-2', 'also say BANANA')
    expect(h.sent[1]).toMatchObject({ priority: 'now' })
  })

  it.each([
    { name: 'a result', frame: { type: 'result', subtype: 'success', is_error: false } },
    { name: 'idle', frame: { type: 'system', subtype: 'session_state_changed', state: 'idle' } }
  ])('ends compaction on $name with no closing status', ({ frame }) => {
    const session = { compacting: false }
    observeClaudeCompaction(session, { type: 'system', subtype: 'status', status: 'compacting' })
    expect(session.compacting).toBe(true)
    observeClaudeCompaction(session, frame)
    expect(session.compacting).toBe(false)
  })
})

describe('Claude gentle steer', () => {
  it.each([
    { gentleSteer: false, priority: 'now', backgrounded: ['toolu_bash_1'] },
    { gentleSteer: true, priority: 'next', backgrounded: [] }
  ])(
    'gentleSteer=$gentleSteer steers with $priority while a command runs',
    async ({ gentleSteer, priority, backgrounded }) => {
      const h = openHarness({ gentleSteer })
      await h.startSession()
      const promptUuid = await h.openFirstTurn()
      h.emit(11_900, {
        type: 'assistant',
        uuid: 'asst-1',
        message: {
          id: 'msg_1',
          role: 'assistant',
          model: 'claude-haiku-4-5-20251001',
          content: [
            { type: 'tool_use', id: 'toolu_bash_1', name: 'Bash', input: { command: 'sleep 6' } }
          ]
        }
      })
      h.emit(11_901, {
        type: 'system',
        subtype: 'task_started',
        task_id: 'task-1',
        tool_use_id: 'toolu_bash_1',
        task_type: 'local_bash',
        description: 'sleep 6'
      })

      await h.adapter.dispatch({
        sessionId: 'chat-1',
        clientMessageId: 'client-2',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'say PINEAPPLE' }] },
        fence: 1
      })
      const steerUuid = sentUuid(h.sent[1])
      expect(h.sent[1]).toMatchObject({ uuid: steerUuid, priority })
      expect(h.backgrounded).toEqual(backgrounded)
      if (!gentleSteer) {
        return
      }

      // Captured from claude 2.1.340: `next` lets the command finish, then echoes the steer.
      h.emit(17_400, {
        type: 'user',
        uuid: 'tool-result-1',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'toolu_bash_1', content: 'one' }]
        }
      })
      h.emit(17_401, {
        type: 'user',
        uuid: steerUuid,
        isReplay: true,
        message: { role: 'user', content: [{ type: 'text', text: 'say PINEAPPLE' }] }
      })
      h.emit(19_500, {
        type: 'assistant',
        uuid: 'asst-2',
        message: {
          id: 'msg_2',
          role: 'assistant',
          model: 'claude-haiku-4-5-20251001',
          content: [{ type: 'text', text: 'PINEAPPLE, the command printed one.' }]
        }
      })
      h.emit(19_600, {
        type: 'result',
        subtype: 'success',
        is_error: false,
        terminal_reason: 'completed',
        num_turns: 2,
        result: 'PINEAPPLE, the command printed one.',
        uuid: 'res-1',
        user_message_uuid: promptUuid,
        user_message_uuids: [promptUuid, steerUuid]
      })
      h.emit(19_601, {
        type: 'system',
        subtype: 'session_state_changed',
        state: 'idle',
        uuid: 'st-2'
      })

      expect(h.finalTurns()).toHaveLength(1)
      expect(h.finalTurns()[0]).toMatchObject({ state: 'completed', outcome: 'success' })
      expect(
        h.lateSettlements.find((settlement) => settlement.clientMessageId === 'client-2')
      ).toMatchObject({ answeredInTurn: { via: 'steer' } })
    }
  )
})
