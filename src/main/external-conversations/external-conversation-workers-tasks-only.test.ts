import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { readAgentJournalTurn } from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import { ClaudeTaskInvocations } from '../claude/background-tasks/claude-task-invocations'
import { ClaudeChildWorkDecoder } from '../claude/child-work/claude-child-work-decoder'
import { restateKeptClaudeBackgroundTasks } from '../claude/relay/claude-kept-background-tasks'
import { createClaudeJournalTranslator } from '../claude/structured/journal/claude-structured-journal-translation'
import { createStructuredAgentSessionHostStatusFeed } from '../native-chat/agent-session-wire/observations/structured-agent-session-host-status-feed'
import { chatPaneKey } from './external-conversation-chat'
import { ChatTurns } from './external-conversation-chat-turns'
import type { ConversationEvent } from './external-conversation-events'
import type { LinkedConversation } from './external-conversation-links'
import { countClaudeBackgroundTasks } from './external-conversation-runtime-host'
import {
  CONVERSATION_WORKERS_MAX_RUNNING_MS,
  CONVERSATION_WORKERS_POLL_MS,
  ConversationWorkers,
  conversationWorkerActivities
} from './external-conversation-workers'

const START = 1_800_000_000_000

const makeLink = (overrides: Partial<ExternalConversationLink> = {}): ExternalConversationLink => ({
  source: 'slack',
  externalId: 'T9ACME:C9PAY:1800000000.000100:U9AGENT',
  sessionId: 'sess-thread-1',
  agent: 'claude',
  paneKey: 'chat:sess-thread-1',
  bot: { kind: 'bot', botId: 'agent-patch' },
  createdAt: START,
  ...overrides
})

const makeLinked = (link: ExternalConversationLink): LinkedConversation => ({
  workspace: { worktreeId: 'wt-1', sshHostId: null },
  link
})

describe('tasks-only worker polling and idle status checks', () => {
  it('polls a tasks-only conversation with zero host.workers.read calls', async () => {
    const link = makeLink({
      sessionId: 'sess-tasks-only-1',
      paneKey: chatPaneKey('sess-tasks-only-1')
    })
    let now = START
    let currentTasks = 2
    const workersRead = vi.fn(async () => new Map([[link.sessionId, []]]))
    const readTasks = vi.fn(() => new Map([[link.sessionId, currentTasks]]))
    const emitted: ConversationEvent[] = []
    let scheduledRun: (() => void) | null = null

    const tracker = new ConversationWorkers({
      workerActivities: (links, options) =>
        conversationWorkerActivities({ workers: { read: workersRead, readTasks } }, links, options),
      linkedFor: (paneKey) => (paneKey === link.paneKey ? makeLinked(link) : null),
      emit: (event) => emitted.push(event),
      setTimer: (run) => {
        scheduledRun = run
        return {
          cancel: () => {
            scheduledRun = null
          }
        }
      },
      now: () => now
    })

    const runScheduledPoll = async () => {
      const run = scheduledRun
      expect(run).not.toBeNull()
      scheduledRun = null
      run!()
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
    }

    await tracker.check(link.paneKey, 'turn-ended')
    expect(workersRead).toHaveBeenCalledTimes(1)
    expect(readTasks).toHaveBeenCalledTimes(1)
    expect(emitted).toHaveLength(1)

    // Unchanged task count: zero worker reads and no duplicate event
    now += CONVERSATION_WORKERS_POLL_MS
    await runScheduledPoll()
    expect(workersRead).toHaveBeenCalledTimes(1)
    expect(readTasks).toHaveBeenCalledTimes(2)
    expect(emitted).toHaveLength(1)

    // Decreased task count: still zero worker reads, emits updated count
    currentTasks = 1
    now += CONVERSATION_WORKERS_POLL_MS
    await runScheduledPoll()
    expect(workersRead).toHaveBeenCalledTimes(1)
    expect(readTasks).toHaveBeenCalledTimes(3)
    expect(emitted).toHaveLength(2)
    expect(emitted.at(-1)).toMatchObject({
      kind: 'workers',
      running: false,
      open: 0,
      active: 0,
      tasks: 1
    })

    // 6-hour cap still expires tasks to 0 and stops polling without calling host.workers.read
    now = START + CONVERSATION_WORKERS_MAX_RUNNING_MS
    await runScheduledPoll()
    expect(workersRead).toHaveBeenCalledTimes(1)
    expect(emitted.at(-1)).toMatchObject({
      kind: 'workers',
      running: false,
      open: 0,
      active: 0,
      tasks: 0
    })
    expect(scheduledRun).toBeNull()
  })

  it('does zero host.workers.read calls on idle status observations via ChatTurns', async () => {
    const link = makeLink({
      sessionId: 'sess-idle-obs-1',
      paneKey: chatPaneKey('sess-idle-obs-1')
    })
    let currentWorkers: { state: 'working'; activity: 'working' }[] = []
    let currentTasks = 1
    const workersRead = vi.fn(async () => new Map([[link.sessionId, currentWorkers]]))
    const readTasks = vi.fn(() => new Map([[link.sessionId, currentTasks]]))
    const emitted: ConversationEvent[] = []
    const idleRow: AgentStatusIpcPayload = {
      paneKey: link.paneKey,
      state: 'done',
      prompt: '',
      connectionId: null,
      receivedAt: START,
      stateStartedAt: START,
      structuredHost: 'owned'
    }

    const chats = new ChatTurns({
      setTimer: () => ({ cancel: () => {} }),
      now: () => START,
      workerActivities: (links, options) =>
        conversationWorkerActivities({ workers: { read: workersRead, readTasks } }, links, options),
      linkedFor: (paneKey) => (paneKey === link.paneKey ? makeLinked(link) : null),
      emit: (event) => emitted.push(event),
      readHookRow: () => idleRow,
      pendingPrompt: () => null,
      chatTurnOrigin: () => 'delivery',
      chatTurnDelivered: () => false,
      chatTurnDelivery: () => undefined,
      chatTurnWaiting: () => false,
      runningTurnReported: () => false,
      workLinks: async () => [],
      promptsAudience: () => false,
      turnOpener: () => null,
      asyncQuestionOpener: () => null,
      keepAdoptedTurn: () => {}
    })

    // Tasks-only: initial turn-ended reads workers once; idle observations never call host.workers.read
    await chats.workers.check(link.paneKey, 'turn-ended')
    expect(workersRead).toHaveBeenCalledTimes(1)
    chats.observe(link.paneKey)
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(workersRead).toHaveBeenCalledTimes(1)
    expect(readTasks).toHaveBeenCalledTimes(2)

    currentTasks = 0
    chats.observe(link.paneKey)
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(workersRead).toHaveBeenCalledTimes(1)
    expect(emitted.at(-1)).toMatchObject({
      kind: 'workers',
      running: false,
      open: 0,
      active: 0,
      tasks: 0
    })

    // Even with open workers + tasks, idle observations stay tasks-only and leave open/active untouched
    currentWorkers = [{ state: 'working', activity: 'working' }]
    currentTasks = 1
    await chats.workers.check(link.paneKey, 'turn-ended')
    expect(workersRead).toHaveBeenCalledTimes(2)

    currentTasks = 0
    chats.observe(link.paneKey)
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(workersRead).toHaveBeenCalledTimes(2)
    expect(emitted.at(-1)).toMatchObject({
      kind: 'workers',
      running: true,
      open: 1,
      active: 1,
      tasks: 0
    })
  })

  it('reads only the session with open workers in a mixed poll batch', async () => {
    const openLink = makeLink({
      sessionId: 'sess-mix-open-1',
      paneKey: chatPaneKey('sess-mix-open-1'),
      externalId: 'T9ACME:C9PAY:1800000000.000201:U9AGENT'
    })
    const tasksLink = makeLink({
      sessionId: 'sess-mix-tasks-1',
      paneKey: chatPaneKey('sess-mix-tasks-1'),
      externalId: 'T9ACME:C9PAY:1800000000.000202:U9AGENT'
    })
    const byPane = new Map([
      [openLink.paneKey, makeLinked(openLink)],
      [tasksLink.paneKey, makeLinked(tasksLink)]
    ])
    let now = START
    let tasksCount = 2
    const workersRead = vi.fn(
      async (sessionIds: readonly string[]) =>
        new Map(
          sessionIds.map((id) => [
            id,
            id === openLink.sessionId
              ? [{ state: 'working' as const, activity: 'working' as const }]
              : []
          ])
        )
    )
    const readTasks = vi.fn(
      (sessionIds: readonly string[]) =>
        new Map(sessionIds.map((id) => [id, id === tasksLink.sessionId ? tasksCount : 0]))
    )
    const emitted: ConversationEvent[] = []
    let scheduledRun: (() => void) | null = null

    const tracker = new ConversationWorkers({
      workerActivities: (links, options) =>
        conversationWorkerActivities({ workers: { read: workersRead, readTasks } }, links, options),
      linkedFor: (paneKey) => byPane.get(paneKey) ?? null,
      emit: (event) => emitted.push(event),
      setTimer: (run) => {
        scheduledRun = run
        return {
          cancel: () => {
            scheduledRun = null
          }
        }
      },
      now: () => now
    })

    const runScheduledPoll = async () => {
      const run = scheduledRun
      expect(run).not.toBeNull()
      scheduledRun = null
      run!()
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
    }

    await Promise.all([
      tracker.check(openLink.paneKey, 'turn-ended'),
      tracker.check(tasksLink.paneKey, 'turn-ended')
    ])
    expect(workersRead).toHaveBeenCalledTimes(1)
    expect(workersRead).toHaveBeenCalledWith([openLink.sessionId, tasksLink.sessionId])

    workersRead.mockClear()
    readTasks.mockClear()
    tasksCount = 1
    now += CONVERSATION_WORKERS_POLL_MS
    await runScheduledPoll()

    expect(workersRead).toHaveBeenCalledTimes(1)
    expect(workersRead).toHaveBeenCalledWith([openLink.sessionId])
    expect(readTasks).toHaveBeenCalledTimes(1)
    expect(readTasks).toHaveBeenCalledWith([openLink.sessionId, tasksLink.sessionId])
    expect(emitted.at(-1)).toMatchObject({
      kind: 'workers',
      paneKey: tasksLink.paneKey,
      running: false,
      open: 0,
      active: 0,
      tasks: 1
    })
  })

  it('retries host.workers.read on poll after a failed watch read until it succeeds', async () => {
    const link = makeLink({
      sessionId: 'sess-watch-retry-1',
      paneKey: chatPaneKey('sess-watch-retry-1')
    })
    let now = START
    let failWorkerRead = true
    const workersRead = vi.fn(async () => {
      if (failWorkerRead) {
        throw new Error('orchestration db temporarily busy')
      }
      return new Map([[link.sessionId, []]])
    })
    const emitted: ConversationEvent[] = []
    let scheduledRun: (() => void) | null = null

    const tracker = new ConversationWorkers({
      workerActivities: (links, options) =>
        conversationWorkerActivities(
          {
            workers: {
              read: workersRead,
              readTasks: () => new Map([[link.sessionId, 1]])
            }
          },
          links,
          options
        ),
      linkedFor: (paneKey) => (paneKey === link.paneKey ? makeLinked(link) : null),
      emit: (event) => emitted.push(event),
      setTimer: (run) => {
        scheduledRun = run
        return {
          cancel: () => {
            scheduledRun = null
          }
        }
      },
      now: () => now
    })

    const runScheduledPoll = async () => {
      const run = scheduledRun
      expect(run).not.toBeNull()
      scheduledRun = null
      run!()
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
    }

    // Initial watch read fails; tasks=1 still schedules the poll
    await tracker.check(link.paneKey, 'watch')
    expect(workersRead).toHaveBeenCalledTimes(1)
    expect(emitted.at(-1)).toMatchObject({ kind: 'workers', open: 0, active: 0, tasks: 1 })

    // First poll retries workers.read because watch was unverified; fails again
    now += CONVERSATION_WORKERS_POLL_MS
    await runScheduledPoll()
    expect(workersRead).toHaveBeenCalledTimes(2)

    // Tasks-only check skips workers.read and preserves workersUnverified
    await tracker.check(link.paneKey, 'tasks')
    expect(workersRead).toHaveBeenCalledTimes(2)

    // Next poll retries and succeeds with open=0
    failWorkerRead = false
    now += CONVERSATION_WORKERS_POLL_MS
    await runScheduledPoll()
    expect(workersRead).toHaveBeenCalledTimes(3)

    // Subsequent poll skips host.workers.read now that open=0 is verified
    now += CONVERSATION_WORKERS_POLL_MS
    await runScheduledPoll()
    expect(workersRead).toHaveBeenCalledTimes(3)
  })

  it('clears status and stops polling when the task count hits 0', async () => {
    const link = makeLink({
      sessionId: 'sess-tasks-clear-1',
      paneKey: chatPaneKey('sess-tasks-clear-1')
    })
    let now = START
    let currentTasks = 2
    const workersRead = vi.fn(async () => new Map([[link.sessionId, []]]))
    const emitted: ConversationEvent[] = []
    let scheduledRun: (() => void) | null = null

    const tracker = new ConversationWorkers({
      workerActivities: (links, options) =>
        conversationWorkerActivities(
          {
            workers: {
              read: workersRead,
              readTasks: () => new Map([[link.sessionId, currentTasks]])
            }
          },
          links,
          options
        ),
      linkedFor: (paneKey) => (paneKey === link.paneKey ? makeLinked(link) : null),
      emit: (event) => emitted.push(event),
      setTimer: (run) => {
        scheduledRun = run
        return {
          cancel: () => {
            scheduledRun = null
          }
        }
      },
      now: () => now
    })

    const runScheduledPoll = async () => {
      const run = scheduledRun
      expect(run).not.toBeNull()
      scheduledRun = null
      run!()
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
    }

    await tracker.check(link.paneKey, 'turn-ended')
    expect(workersRead).toHaveBeenCalledTimes(1)
    expect(tracker.hasTasks(link.paneKey)).toBe(true)
    expect(scheduledRun).not.toBeNull()

    currentTasks = 0
    now += CONVERSATION_WORKERS_POLL_MS
    await runScheduledPoll()

    expect(workersRead).toHaveBeenCalledTimes(1)
    expect(emitted.at(-1)).toMatchObject({
      kind: 'workers',
      running: false,
      open: 0,
      active: 0,
      tasks: 0
    })
    expect(tracker.snapshotOf(link.paneKey)).toEqual({
      workersRunning: false,
      workers: { open: 0, active: 0, tasks: 0 }
    })
    expect(tracker.hasTasks(link.paneKey)).toBe(false)
    expect(scheduledRun).toBeNull()
  })

  it('uses the shared live background-work predicate for Slack task counts, kept-restart commands, and non-Claude sessions', async () => {
    const claudeId = 'sess-shared-claude'
    const codexId = 'sess-shared-codex'
    const claudeLink = makeLink({ sessionId: claudeId, paneKey: chatPaneKey(claudeId) })
    const codexLink = makeLink({
      sessionId: codexId,
      paneKey: chatPaneKey(codexId),
      agent: 'codex',
      externalId: 'T9ACME:C9PAY:1800000000.000200:U9AGENT'
    })
    const location = {
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      wslDistro: null,
      workspaceId: 'wt-1',
      workspaceKind: 'git-worktree'
    } as const
    let clock = START
    const server = new AgentHookServer()
    const decoder = new ClaudeChildWorkDecoder(
      new ClaudeTaskInvocations(undefined, (id) => id === 'toolu_mon')
    )
    const sessions = new Map([
      [
        claudeId,
        {
          params: { provider: 'claude' as const, location },
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test does not exercise journal reads on statusFeed
          journal: { cursor: () => ({ epoch: 'e1', sequence: 1 }) } as never
        }
      ],
      [
        codexId,
        {
          params: { provider: 'codex' as const, location },
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test does not exercise journal reads on statusFeed
          journal: { cursor: () => ({ epoch: 'e1', sequence: 1 }) } as never
        }
      ]
    ])
    const statusFeed = createStructuredAgentSessionHostStatusFeed({
      sessions,
      now: () => clock,
      currentWork: async () => null,
      deps: () => ({
        store: {
          getConversation: () => null,
          replacedRuntime: () => undefined,
          listConversations: () => [],
          isSessionTabRetired: () => false
        },
        logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
        statusSink: {
          publish: (summary, subject) => server.ingestStructuredStatus(summary, subject),
          forget: (subject) => server.dropStructuredStatus(subject),
          publishChildWork: (subject, ev, p, auth) =>
            server.structuredChildWork.ingest(subject, ev, p, auth),
          readChildWork: (subject) => server.structuredChildWork.views(subject),
          readChildWorkRecords: (subject) => server.structuredChildWork.records(subject),
          readChildWorkHandles: (subject) => server.structuredChildWork.handles(subject),
          readCommandDetail: (subject, id) => server.structuredChildWork.commandDetail(subject, id)
        }
      })
    })
    const origins: string[] = []
    const translator = createClaudeJournalTranslator({
      sink: {
        appendItem: (_id, body) => {
          const origin = readAgentJournalTurn(body)?.originTurnItemId
          if (origin) {
            origins.push(origin)
          }
        },
        appendTombstone: () => {},
        publish: () => {}
      }
    })
    const emitted: ConversationEvent[] = []
    const linksByPane = new Map([
      [claudeLink.paneKey, makeLinked(claudeLink)],
      [codexLink.paneKey, makeLinked(codexLink)]
    ])
    const tracker = new ConversationWorkers({
      workerActivities: (links, options) =>
        conversationWorkerActivities(
          {
            workers: {
              read: async () => new Map(),
              readTasks: (ids) =>
                new Map(ids.map((id) => [id, statusFeed.backgroundWork.read(id).count]))
            }
          },
          links,
          options
        ),
      linkedFor: (paneKey) => linksByPane.get(paneKey) ?? null,
      emit: (event) => emitted.push(event),
      setTimer: () => ({ cancel: () => {} }),
      now: () => clock
    })
    const frame = (msg: Record<string, unknown>, opts?: { startsTurn?: boolean }) => {
      const at = clock++
      const withSession = { session_id: 'claude-shared-1', ...msg }
      decoder.observe(withSession, translator.childToolOwner)
      translator.handle({
        type: 'message',
        sessionId: claudeId,
        message: withSession,
        observedAt: at,
        ...(opts?.startsTurn ? { startsTurn: true } : {})
      })
      const edges = decoder.drain(at)
      if (edges.length > 0) {
        statusFeed.publishChildWork(claudeId, edges)
      }
    }
    const started = (
      task_id: string,
      task_type: string,
      is_backgrounded: boolean,
      extra: Record<string, unknown> = {}
    ) => ({
      type: 'system',
      subtype: 'task_started',
      task_id,
      task_type,
      is_backgrounded,
      uuid: `ts-${task_id}`,
      ...extra
    })
    const ended = (task_id: string, tool_use_id?: string) => ({
      type: 'system',
      subtype: 'task_notification',
      task_id,
      ...(tool_use_id ? { tool_use_id } : {}),
      status: 'completed',
      summary: `${task_id} done`,
      uuid: `tn-${task_id}`
    })
    const toolCall = (id: string, name: string, input: Record<string, unknown>) => ({
      type: 'tool_use',
      id,
      name,
      input
    })

    try {
      // Non-Claude live background command is admitted to the server yet never counts or blocks.
      statusFeed.publishChildWork(codexId, [
        {
          type: 'live',
          observedAt: clock++,
          child: {
            handle: { idKind: 'task_id', id: 'codex_cmd_1', runId: 'toolu_codex_1' },
            kind: 'command',
            residency: 'background',
            state: 'working',
            stoppable: true
          }
        }
      ])
      expect(statusFeed.readChildWorkRecords(codexId)).toHaveLength(1)
      expect(statusFeed.backgroundWork.read(codexId)).toEqual({ count: 0, blocking: false })
      expect(countClaudeBackgroundTasks(statusFeed.readChildWorkRecords(codexId) ?? [])).toBe(0)
      await tracker.check(codexLink.paneKey, 'turn-ended')
      expect(tracker.snapshotOf(codexLink.paneKey)).toEqual({
        workersRunning: false,
        workers: { open: 0, active: 0, tasks: 0 }
      })

      // Kept-restart background Bash command (kind='unknown', no launch info) counts and blocks.
      restateKeptClaudeBackgroundTasks(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: restateKeptClaudeBackgroundTasks only calls backgroundTasks.restate in this test
        { childWork: decoder, backgroundTasks: { restate: () => {} } as never },
        ['bash_kept'],
        false
      )
      statusFeed.publishChildWork(claudeId, decoder.drain(clock++))
      expect(statusFeed.backgroundWork.read(claudeId)).toMatchObject({ count: 1, blocking: true })
      expect(countClaudeBackgroundTasks(statusFeed.readChildWorkRecords(claudeId) ?? [])).toBe(1)
      await tracker.check(claudeLink.paneKey, 'turn-ended')
      expect(emitted.at(-1)).toMatchObject({ kind: 'workers', tasks: 1 })
      frame(ended('bash_kept'))
      await tracker.check(claudeLink.paneKey, 'tasks')
      expect(emitted.at(-1)).toMatchObject({ kind: 'workers', tasks: 0 })

      // Shared fixture: monitor, worker-start (direct + wrapped), foreground, PowerShell check --wait, workflow, nested grandchild, and real background work.
      frame(
        {
          type: 'user',
          uuid: 'u-1',
          parent_tool_use_id: null,
          message: { role: 'user', content: [{ type: 'text', text: 'go' }] }
        },
        { startsTurn: true }
      )
      frame({
        type: 'assistant',
        uuid: 'a-tools',
        message: {
          role: 'assistant',
          content: [
            toolCall('toolu_mon', 'Monitor', { command: 'tail -f app.log' }),
            toolCall('toolu_ws', 'Bash', {
              command: 'orca orchestration worker-start --spec "a"',
              run_in_background: true
            }),
            toolCall('toolu_ws_wrap', 'Bash', {
              command: 'timeout 30 orca orchestration worker-start --spec "b"',
              run_in_background: true
            }),
            toolCall('toolu_fg', 'Agent', { prompt: 'fg', run_in_background: false }),
            toolCall('toolu_cw_ps', 'PowerShell', {
              command: 'timeout 60 orca orchestration check --wait',
              run_in_background: true
            }),
            toolCall('toolu_agent', 'Agent', { prompt: 'scan', run_in_background: true }),
            toolCall('toolu_cmd', 'Bash', { command: 'pnpm test', run_in_background: true })
          ]
        }
      })
      frame(started('t_mon', 'local_bash', true, { tool_use_id: 'toolu_mon' }))
      frame(started('t_ws', 'local_bash', true, { tool_use_id: 'toolu_ws' }))
      frame(started('t_ws_wrap', 'local_bash', true, { tool_use_id: 'toolu_ws_wrap' }))
      frame(started('t_fg', 'local_agent', false, { tool_use_id: 'toolu_fg' }))
      expect(statusFeed.backgroundWork.read(claudeId)).toEqual({ count: 0, blocking: false })

      frame(started('t_cw_ps', 'local_bash', true, { tool_use_id: 'toolu_cw_ps' }))
      frame(started('t_wf', 'local_workflow', true))
      frame({ type: 'result', subtype: 'success', uuid: 'r-1', result: '' })
      expect(statusFeed.backgroundWork.read(claudeId)).toMatchObject({ count: 0, blocking: true })
      await tracker.check(claudeLink.paneKey, 'tasks')
      expect(tracker.snapshotOf(claudeLink.paneKey).workers?.tasks).toBe(0)

      frame(ended('t_ws_wrap', 'toolu_ws_wrap'))
      frame({ type: 'result', subtype: 'success', uuid: 'r-ws', result: '' })
      expect(origins).toEqual([])

      frame(ended('t_cw_ps', 'toolu_cw_ps'))
      frame({ type: 'result', subtype: 'success', uuid: 'r-2', result: '' })
      expect(new Set(origins).size).toBe(1)
      expect(statusFeed.backgroundWork.read(claudeId)).toMatchObject({ count: 0, blocking: true })
      frame(ended('t_wf'))
      expect(statusFeed.backgroundWork.read(claudeId)).toEqual({ count: 0, blocking: false })

      frame(started('t_agent', 'local_agent', true, { tool_use_id: 'toolu_agent' }))
      frame(started('t_cmd', 'local_bash', true, { tool_use_id: 'toolu_cmd' }))
      frame(started('t_nested', 'local_bash', true, { parent_task_id: 't_agent' }))
      expect(statusFeed.backgroundWork.read(claudeId)).toMatchObject({ count: 2, blocking: true })
      await tracker.check(claudeLink.paneKey, 'turn-ended')
      expect(emitted.at(-1)).toMatchObject({ kind: 'workers', tasks: 2 })
      frame(ended('t_cmd', 'toolu_cmd'))
      await tracker.check(claudeLink.paneKey, 'tasks')
      expect(emitted.at(-1)).toMatchObject({ kind: 'workers', tasks: 1 })
      frame(ended('t_agent', 'toolu_agent'))
      await tracker.check(claudeLink.paneKey, 'tasks')
      expect(emitted.at(-1)).toMatchObject({ kind: 'workers', tasks: 0 })
    } finally {
      translator.dispose()
    }
  })
})
