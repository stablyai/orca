import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { makeStructuredAgentStatusSubject } from '../../shared/agent-status/contracts/agent-status-subject'
import { CONNECTOR_CLOUD_WORKERS_STATUS_FEATURE } from '../../shared/connector-cloud-features'
import { CONNECTOR_CLIENT_LIMITS } from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import { ClaudeTaskInvocations } from '../claude/background-tasks/claude-task-invocations'
import { ClaudeChildWorkDecoder } from '../claude/child-work/claude-child-work-decoder'
import { ConnectorActiveConversations } from '../connector-cloud/connector-active-conversations'
import { toConnectorEvent } from '../connector-cloud/connector-event-wire'
import { connectorSnapshot } from '../connector-cloud/connector-snapshot'
import { chatPaneKey } from './external-conversation-chat'
import type { ConversationEvent } from './external-conversation-events'
import type { LinkedConversation } from './external-conversation-links'
import { countClaudeBackgroundTasks } from './external-conversation-runtime-host'
import {
  CONVERSATION_WORKERS_MAX_RUNNING_MS,
  CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS,
  CONVERSATION_WORKERS_POLL_MS,
  ConversationWorkers,
  conversationWorkerActivities,
  type ConversationWorkersHost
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

describe('desktop conversation workers status counts', () => {
  it('counts open dispatches and active workers including background waits', async () => {
    const threadLink = makeLink()
    const host: { workers: ConversationWorkersHost } = {
      workers: {
        read: async () =>
          new Map([
            [
              threadLink.sessionId,
              [
                // Mid-turn working
                { state: 'working', activity: 'working', pendingQuestion: false },
                // Turn ended but running background task -> still active
                {
                  state: 'working',
                  activity: 'done',
                  pendingQuestion: false,
                  backgroundWait: { since: START, commands: ['pnpm test'] }
                },
                // Finished turn without reporting -> open, not active
                { state: 'working', activity: 'done', pendingQuestion: false },
                // Waiting on coordinator question -> open, not active
                { state: 'working', activity: 'working', pendingQuestion: true },
                // Closed dispatch -> not open
                { state: 'completed', activity: 'done', pendingQuestion: false },
                { state: 'stopped', activity: 'done', pendingQuestion: false }
              ]
            ]
          ])
      }
    }

    const result = await conversationWorkerActivities(host, [threadLink])
    expect(result?.get(threadLink.sessionId)).toEqual({
      activity: 'working',
      open: 4,
      active: 2,
      tasks: 0
    })
  })

  it('skips Home chat (bot-chat) links completely', async () => {
    const homeLink = makeLink({
      sessionId: 'sess-home-1',
      paneKey: 'chat:sess-home-1',
      bot: { kind: 'bot-chat', botId: 'agent-patch' }
    })
    const read = vi.fn(
      async () =>
        new Map([
          [homeLink.sessionId, [{ state: 'working' as const, activity: 'working' as const }]]
        ])
    )
    const emitted: ConversationEvent[] = []
    let timerCallback: (() => void) | null = null

    const activities = await conversationWorkerActivities({ workers: { read } }, [homeLink])
    expect(read).not.toHaveBeenCalled()
    expect(activities?.get(homeLink.sessionId)).toEqual({
      activity: 'none',
      open: 0,
      active: 0,
      tasks: 0
    })

    const tracker = new ConversationWorkers({
      workerActivities: (links, options) =>
        conversationWorkerActivities({ workers: { read } }, links, options),
      linkedFor: () => makeLinked(homeLink),
      emit: (event) => emitted.push(event),
      setTimer: (run) => {
        timerCallback = run
        return {
          cancel: () => {
            timerCallback = null
          }
        }
      },
      now: () => START
    })

    await tracker.check(homeLink.paneKey, 'turn-ended')
    await tracker.check(homeLink.paneKey, 'watch')
    expect(read).not.toHaveBeenCalled()
    expect(emitted).toEqual([])
    expect(tracker.snapshotOf(homeLink.paneKey)).toEqual({})
    expect(timerCallback).toBeNull()
  })

  it('polls every 10s and emits count transitions 2 -> 1 -> waiting -> 0, and respects the 6h cap', async () => {
    const link = makeLink()
    let now = START
    let currentWorkers: {
      state: 'working' | 'completed'
      activity: 'working' | 'done'
      pendingQuestion?: boolean
    }[] = [
      { state: 'working', activity: 'working' },
      { state: 'working', activity: 'working' }
    ]
    const emitted: ConversationEvent[] = []
    let scheduledDelay: number | null = null
    let scheduledRun: (() => void) | null = null

    const tracker = new ConversationWorkers({
      workerActivities: (links, options) =>
        conversationWorkerActivities(
          { workers: { read: async () => new Map([[link.sessionId, currentWorkers]]) } },
          links,
          options
        ),
      linkedFor: (paneKey) => (paneKey === link.paneKey ? makeLinked(link) : null),
      emit: (event) => emitted.push(event),
      setTimer: (run, delayMs) => {
        scheduledDelay = delayMs
        scheduledRun = run
        return {
          cancel: () => {
            scheduledRun = null
          }
        }
      },
      now: () => now
    })

    await tracker.check(link.paneKey, 'turn-ended')
    expect(emitted).toEqual([
      expect.objectContaining({ kind: 'workers', running: true, open: 2, active: 2 })
    ])
    expect(scheduledDelay).toBe(CONVERSATION_WORKERS_POLL_MS)
    expect(tracker.snapshotOf(link.paneKey)).toEqual({
      workersRunning: true,
      workers: { open: 2, active: 2, tasks: 0 }
    })

    const runScheduledPoll = async () => {
      const run = scheduledRun
      expect(run).not.toBeNull()
      scheduledRun = null
      run!()
      await tracker.check(link.paneKey, 'poll')
    }

    // 2 -> 1 working
    currentWorkers = [
      { state: 'working', activity: 'working' },
      { state: 'completed', activity: 'done' }
    ]
    now += CONVERSATION_WORKERS_POLL_MS
    await runScheduledPoll()
    expect(emitted.at(-1)).toMatchObject({ kind: 'workers', running: true, open: 1, active: 1 })

    // 1 working -> 1 waiting (active: 0)
    currentWorkers = [{ state: 'working', activity: 'done' }]
    now += CONVERSATION_WORKERS_POLL_MS
    await runScheduledPoll()
    expect(emitted.at(-1)).toMatchObject({ kind: 'workers', running: false, open: 1, active: 0 })

    // 6-hour cap expires open count to 0 and stops scheduling polls
    now += CONVERSATION_WORKERS_MAX_RUNNING_MS
    await runScheduledPoll()
    expect(emitted.at(-1)).toMatchObject({ kind: 'workers', running: false, open: 0, active: 0 })
    expect(scheduledRun).toBeNull()
  })

  it('keeps open count non-zero past the 15-minute unverifiable bound and recovers when the host returns', async () => {
    const link = makeLink()
    let now = START
    let currentWorkers: { state: 'working' | 'unverifiable'; activity: 'working' | 'done' }[] = [
      { state: 'working', activity: 'working' },
      { state: 'working', activity: 'working' }
    ]
    const emitted: ConversationEvent[] = []
    let scheduledRun: (() => void) | null = null

    const tracker = new ConversationWorkers({
      workerActivities: (links, options) =>
        conversationWorkerActivities(
          { workers: { read: async () => new Map([[link.sessionId, currentWorkers]]) } },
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

    await tracker.check(link.paneKey, 'turn-ended')
    expect(emitted.at(-1)).toMatchObject({ kind: 'workers', running: true, open: 2, active: 2 })

    // Paired host becomes unreachable -> unverifiable for 16 minutes (> 15m bound).
    currentWorkers = [
      { state: 'unverifiable', activity: 'done' },
      { state: 'unverifiable', activity: 'done' }
    ]
    now += CONVERSATION_WORKERS_POLL_MS
    await tracker.check(link.paneKey, 'poll')
    expect(emitted.at(-1)).toMatchObject({ kind: 'workers', running: true, open: 2, active: 0 })

    now += CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS + 60_000
    await tracker.check(link.paneKey, 'poll')
    // Legacy `running` drops to false, but `open` stays 2 so the cloud does not permanently latch.
    expect(emitted.at(-1)).toMatchObject({ kind: 'workers', running: false, open: 2, active: 0 })
    expect(scheduledRun).not.toBeNull()

    // Host returns at 20 minutes: resumes active spinning.
    currentWorkers = [
      { state: 'working', activity: 'working' },
      { state: 'working', activity: 'working' }
    ]
    now += 4 * 60_000
    await tracker.check(link.paneKey, 'poll')
    expect(emitted.at(-1)).toMatchObject({ kind: 'workers', running: true, open: 2, active: 2 })
  })

  it('does not reset the 6-hour cap on follow-up turns while workers remain open', async () => {
    const link = makeLink()
    let now = START
    const currentWorkers = [{ state: 'working' as const, activity: 'working' as const }]
    const emitted: ConversationEvent[] = []

    const tracker = new ConversationWorkers({
      workerActivities: (links, options) =>
        conversationWorkerActivities(
          { workers: { read: async () => new Map([[link.sessionId, currentWorkers]]) } },
          links,
          options
        ),
      linkedFor: (paneKey) => (paneKey === link.paneKey ? makeLinked(link) : null),
      emit: (event) => emitted.push(event),
      setTimer: () => ({ cancel: () => {} }),
      now: () => now
    })

    await tracker.check(link.paneKey, 'turn-ended')
    expect(emitted.at(-1)).toMatchObject({ kind: 'workers', open: 1, active: 1 })

    // 5 hours in: a follow-up turn ends while the worker is still open.
    now += 5 * 60 * 60 * 1000
    await tracker.check(link.paneKey, 'turn-ended')
    expect(tracker.snapshotOf(link.paneKey)).toEqual({
      workersRunning: true,
      workers: { open: 1, active: 1, tasks: 0 }
    })

    // 1 hour later (6 hours from original start): cap expires open to 0.
    now += 60 * 60 * 1000
    await tracker.check(link.paneKey, 'poll')
    expect(emitted.at(-1)).toMatchObject({ kind: 'workers', running: false, open: 0, active: 0 })
  })

  it('gates { open, active, tasks } behind workers.status and produces payloads accepted by old clouds', () => {
    const link = makeLink()
    const event: ConversationEvent = {
      kind: 'workers',
      conversation: { source: 'slack', externalId: link.externalId },
      paneKey: link.paneKey,
      worktreeId: 'wt-1',
      running: true,
      open: 2,
      active: 1,
      tasks: 3
    }

    // New desktop + new cloud (lists workers.status); preserves event.running and separate tasks count
    const toNew = toConnectorEvent(
      event,
      new Set(['workers', CONNECTOR_CLOUD_WORKERS_STATUS_FEATURE])
    )
    expect(toNew).toEqual({
      kind: 'workers',
      conversation: { source: 'slack', externalId: link.externalId },
      paneKey: link.paneKey,
      running: true,
      open: 2,
      active: 1,
      tasks: 3
    })

    // Tasks-only event never folds tasks into worker open/active or legacy running
    const tasksOnlyWire = toConnectorEvent(
      { ...event, running: false, open: 0, active: 0, tasks: 2 },
      new Set(['workers', CONNECTOR_CLOUD_WORKERS_STATUS_FEATURE])
    )
    expect(tasksOnlyWire).toMatchObject({ running: false, open: 0, active: 0, tasks: 2 })

    // Old #1503 cloud (knows workers.status, predates `tasks`): strips unknown `tasks` and sees open=0, active=0
    const oldCloudWorkersEventSchema = z.object({
      kind: z.literal('workers'),
      conversation: z.object({ source: z.literal('slack'), externalId: z.string().min(1) }),
      paneKey: z.string().min(1),
      running: z.boolean(),
      open: z.number().int().min(0).max(1_000).optional(),
      active: z.number().int().min(0).max(1_000).optional()
    })
    const oldCloudWorkerCountsSchema = z.looseObject({
      open: z.number().int().min(0).max(1_000),
      active: z.number().int().min(0).max(1_000)
    })
    const parsedOldEvent = oldCloudWorkersEventSchema.safeParse(tasksOnlyWire)
    expect(parsedOldEvent.success).toBe(true)
    expect(parsedOldEvent.data).toMatchObject({ running: false, open: 0, active: 0 })
    expect(oldCloudWorkerCountsSchema.safeParse(tasksOnlyWire).success).toBe(true)

    // Pre-#1503 cloud (lists only legacy workers): receives running only, never mislabeling tasks as workers
    const toLegacyTasksOnly = toConnectorEvent(
      { ...event, running: false, open: 0, active: 0, tasks: 2 },
      new Set(['workers'])
    )
    expect(toLegacyTasksOnly).toEqual({
      kind: 'workers',
      conversation: { source: 'slack', externalId: link.externalId },
      paneKey: link.paneKey,
      running: false
    })
    expect('open' in toLegacyTasksOnly!).toBe(false)
    expect('active' in toLegacyTasksOnly!).toBe(false)
    expect('tasks' in toLegacyTasksOnly!).toBe(false)

    // Snapshot keeps tasks-only conversations active and gates counts behind workers.status
    const rawSnapshot = {
      kind: 'snapshot' as const,
      conversations: [
        {
          conversation: { source: 'slack' as const, externalId: link.externalId },
          paneKey: link.paneKey,
          worktreeId: 'wt-1',
          agent: 'claude' as const,
          working: false,
          prompt: null,
          turnId: START,
          activeAt: START - CONNECTOR_CLIENT_LIMITS.snapshotActiveWindowMs - 60_000,
          workersRunning: false,
          workers: { open: 0, active: 0, tasks: 2 }
        }
      ]
    }
    const snapNew = connectorSnapshot(
      rawSnapshot,
      START,
      new Set([CONNECTOR_CLOUD_WORKERS_STATUS_FEATURE])
    )
    expect(snapNew.snapshot.conversations[0]?.workers).toEqual({ open: 0, active: 0, tasks: 2 })
    expect(
      oldCloudWorkerCountsSchema.safeParse(snapNew.snapshot.conversations[0]?.workers).success
    ).toBe(true)

    const snapOld = connectorSnapshot(rawSnapshot, START, new Set(['workers']))
    expect(snapOld.snapshot.conversations[0]?.workers).toBeUndefined()

    // Active conversation tracker stays non-idle while waiting workers or background tasks are open
    const active = new ConnectorActiveConversations()
    active.observe({ ...event, running: false, open: 1, active: 0, tasks: 0 })
    expect(active.idle).toBe(false)
    active.observe({ ...event, running: false, open: 0, active: 0, tasks: 0 })
    expect(active.idle).toBe(true)
    active.observe(rawSnapshot)
    expect(active.idle).toBe(false)
    active.observe({ ...event, running: false, open: 0, active: 0, tasks: 0 })
    expect(active.idle).toBe(true)
    active.observe({ ...event, running: false, open: 0, active: 0, tasks: 1 })
    expect(active.idle).toBe(false)
    active.observe({ ...event, running: false, open: 0, active: 0, tasks: 0 })
    expect(active.idle).toBe(true)
  })

  it('counts live top-level Claude background commands and subagents, clears on finish, and excludes monitors and worker commands', async () => {
    const link = makeLink({
      sessionId: 'sess-thread-bg-1',
      paneKey: chatPaneKey('sess-thread-bg-1')
    })
    const subject = makeStructuredAgentStatusSubject(
      {
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        wslDistro: null,
        workspaceId: 'wt-1',
        workspaceKind: 'git-worktree'
      },
      link.sessionId
    )
    const server = new AgentHookServer()
    server.ingestStructuredStatus(
      {
        sessionId: link.sessionId,
        workspaceId: 'wt-1',
        agent: 'claude',
        status: 'idle',
        latestPrompt: '',
        hostExecutionOwned: true,
        updatedAt: START
      },
      subject
    )

    const monitorCalls = new Set<string>(['toolu_monitor'])
    const invocations = new ClaudeTaskInvocations(undefined, (id) => monitorCalls.has(id))
    const decoder = new ClaudeChildWorkDecoder(invocations)
    let tick = START
    const feed = (message: Record<string, unknown>, provider: 'claude' | 'codex' = 'claude') => {
      decoder.observe(message)
      const evidence = decoder.drain((tick += 10))
      if (evidence.length > 0) {
        server.structuredChildWork.ingest(subject, evidence, provider)
      }
    }

    // Monitor (announced as local_bash and as monitor), worker-start, worker-wait, and foreground work
    feed({
      type: 'assistant',
      session_id: 'claude-sess-1',
      uuid: 'frame-1',
      message: {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_monitor',
            name: 'Monitor',
            input: { command: 'tail -f app.log' }
          },
          {
            type: 'tool_use',
            id: 'toolu_worker_start',
            name: 'Bash',
            input: {
              command: 'orca orchestration worker-start --spec "audit"',
              run_in_background: true
            }
          },
          {
            type: 'tool_use',
            id: 'toolu_worker_start_cmd',
            name: 'Bash',
            input: {
              command: 'orca.cmd orchestration worker-start --spec "audit"',
              run_in_background: true
            }
          },
          {
            type: 'tool_use',
            id: 'toolu_worker_wait',
            name: 'Bash',
            input: { command: 'orca orchestration check --wait', run_in_background: true }
          },
          {
            type: 'tool_use',
            id: 'toolu_bg_cmd',
            name: 'Bash',
            input: { command: 'pnpm test', run_in_background: true }
          },
          {
            type: 'tool_use',
            id: 'toolu_bg_agent',
            name: 'Agent',
            input: { description: 'Inspect logs', run_in_background: true }
          }
        ]
      }
    })
    feed({
      type: 'system',
      subtype: 'task_started',
      task_id: 'task_mon_bash',
      tool_use_id: 'toolu_monitor',
      task_type: 'local_bash',
      is_backgrounded: true,
      description: 'Watch logs'
    })
    feed({
      type: 'system',
      subtype: 'task_started',
      task_id: 'task_mon_explicit',
      task_type: 'monitor',
      is_backgrounded: true,
      description: 'Watch builds'
    })
    feed({
      type: 'system',
      subtype: 'task_started',
      task_id: 'task_worker_start',
      tool_use_id: 'toolu_worker_start',
      task_type: 'local_bash',
      is_backgrounded: true,
      description: 'Launch helper'
    })
    feed({
      type: 'system',
      subtype: 'task_started',
      task_id: 'task_worker_start_cmd',
      tool_use_id: 'toolu_worker_start_cmd',
      task_type: 'local_bash',
      is_backgrounded: true,
      description: 'Launch Windows helper'
    })
    feed({
      type: 'system',
      subtype: 'task_started',
      task_id: 'task_workflow',
      task_type: 'local_workflow',
      is_backgrounded: true,
      description: 'Background workflow'
    })
    feed({
      type: 'system',
      subtype: 'task_started',
      task_id: 'task_worker_wait',
      tool_use_id: 'toolu_worker_wait',
      task_type: 'local_bash',
      is_backgrounded: true,
      description: 'Wait for worker'
    })
    feed({
      type: 'system',
      subtype: 'task_started',
      task_id: 'task_fg_cmd',
      task_type: 'local_bash',
      is_backgrounded: false,
      description: 'Foreground check'
    })
    feed(
      {
        type: 'system',
        subtype: 'task_started',
        task_id: 'task_codex_bg',
        task_type: 'local_bash',
        is_backgrounded: true,
        description: 'Non-Claude background task'
      },
      'codex'
    )

    // None of the excluded tasks count
    expect(
      countClaudeBackgroundTasks(server.structuredChildWork.recordsForPane(link.paneKey))
    ).toBe(0)

    // Start a real background command, a background subagent, and a nested grandchild under the subagent
    feed({
      type: 'system',
      subtype: 'task_started',
      task_id: 'task_bg_cmd',
      tool_use_id: 'toolu_bg_cmd',
      task_type: 'local_bash',
      is_backgrounded: true,
      description: 'Run test suite'
    })
    feed({
      type: 'system',
      subtype: 'task_started',
      task_id: 'task_bg_agent',
      tool_use_id: 'toolu_bg_agent',
      task_type: 'local_agent',
      is_backgrounded: true,
      description: 'Inspect retry logs'
    })
    feed({
      type: 'system',
      subtype: 'task_started',
      task_id: 'task_grandchild',
      parent_task_id: 'task_bg_agent',
      task_type: 'local_bash',
      is_backgrounded: true,
      description: 'Nested grep'
    })

    let now = START
    let currentWorkers: { state: 'working'; activity: 'working' }[] = []
    let readTasksCalls = 0
    const emitted: ConversationEvent[] = []
    let scheduledRun: (() => void) | null = null
    const tracker = new ConversationWorkers({
      workerActivities: (links, options) =>
        conversationWorkerActivities(
          {
            workers: {
              read: async () => new Map([[link.sessionId, currentWorkers]]),
              readTasks: () => {
                readTasksCalls += 1
                return new Map([
                  [
                    link.sessionId,
                    countClaudeBackgroundTasks(
                      server.structuredChildWork.recordsForPane(link.paneKey)
                    )
                  ]
                ])
              }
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

    // Both background command and subagent count (grandchild excluded); worker counts stay 0
    await tracker.check(link.paneKey, 'turn-ended')
    expect(readTasksCalls).toBe(1)
    expect(emitted.at(-1)).toMatchObject({
      kind: 'workers',
      running: false,
      open: 0,
      active: 0,
      tasks: 2
    })
    expect(tracker.snapshotOf(link.paneKey)).toEqual({
      workersRunning: false,
      workers: { open: 0, active: 0, tasks: 2 }
    })
    expect(scheduledRun).not.toBeNull()

    // Starting an orchestration worker on a follow-up turn preserves both counts independently
    currentWorkers = [{ state: 'working', activity: 'working' }]
    now += CONVERSATION_WORKERS_POLL_MS
    await tracker.check(link.paneKey, 'turn-ended')
    expect(readTasksCalls).toBe(2)
    expect(emitted.at(-1)).toMatchObject({
      kind: 'workers',
      running: true,
      open: 1,
      active: 1,
      tasks: 2
    })
    expect(scheduledRun).not.toBeNull()

    // Background command finishes -> scheduled poll reads count, drops 2 -> 1, and re-schedules
    currentWorkers = []
    feed({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'task_bg_cmd',
      tool_use_id: 'toolu_bg_cmd',
      status: 'completed'
    })
    now += CONVERSATION_WORKERS_POLL_MS
    await runScheduledPoll()
    expect(readTasksCalls).toBe(3)
    expect(emitted.at(-1)).toMatchObject({
      kind: 'workers',
      running: false,
      open: 0,
      active: 0,
      tasks: 1
    })
    expect(scheduledRun).not.toBeNull()

    // Background subagent finishes -> scheduled poll reads count, drops 1 -> 0, and stops polling
    feed({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'task_bg_agent',
      tool_use_id: 'toolu_bg_agent',
      status: 'completed'
    })
    now += CONVERSATION_WORKERS_POLL_MS
    await runScheduledPoll()
    expect(readTasksCalls).toBe(4)
    expect(emitted.at(-1)).toMatchObject({
      kind: 'workers',
      running: false,
      open: 0,
      active: 0,
      tasks: 0
    })
    expect(scheduledRun).toBeNull()
  })

  it('carries fresh task counts when workers.read rejects and keeps worker and task 6-hour caps independent', async () => {
    const link = makeLink({
      sessionId: 'sess-thread-cap-1',
      paneKey: chatPaneKey('sess-thread-cap-1')
    })
    let now = START
    let failWorkerRead = true
    let currentWorkers: { state: 'working'; activity: 'working' }[] = []
    let currentTasks = 1
    const emitted: ConversationEvent[] = []
    let scheduledRun: (() => void) | null = null

    const tracker = new ConversationWorkers({
      workerActivities: (links, options) =>
        conversationWorkerActivities(
          {
            workers: {
              read: async () => {
                if (failWorkerRead) {
                  throw new Error('orchestration reader busy')
                }
                return new Map([[link.sessionId, currentWorkers]])
              },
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

    // First read: workers.read rejects, yet fresh task count=1 is emitted and schedules polling
    await tracker.check(link.paneKey, 'turn-ended')
    expect(emitted.at(-1)).toMatchObject({
      kind: 'workers',
      running: false,
      open: 0,
      active: 0,
      tasks: 1
    })
    expect(scheduledRun).not.toBeNull()

    // Task starts at t=0; worker read recovers and first worker starts at t=5h59m
    failWorkerRead = false
    currentWorkers = [{ state: 'working', activity: 'working' }]
    now = START + CONVERSATION_WORKERS_MAX_RUNNING_MS - 60_000
    await runScheduledPoll()
    expect(emitted.at(-1)).toMatchObject({
      kind: 'workers',
      running: true,
      open: 1,
      active: 1,
      tasks: 1
    })

    // At t=6h: task cap expires to 0, while the 1-minute-old worker stays open/active and polling
    now = START + CONVERSATION_WORKERS_MAX_RUNNING_MS
    await runScheduledPoll()
    expect(emitted.at(-1)).toMatchObject({
      kind: 'workers',
      running: true,
      open: 1,
      active: 1,
      tasks: 0
    })
    expect(scheduledRun).not.toBeNull()

    // Start a fresh task at t=6h+10s, then finish it while workers.read rejects -> tasks clears to 0, open stays 1
    currentTasks = 1
    now += CONVERSATION_WORKERS_POLL_MS
    await runScheduledPoll()
    expect(emitted.at(-1)).toMatchObject({
      kind: 'workers',
      running: true,
      open: 1,
      active: 1,
      tasks: 1
    })

    currentTasks = 0
    failWorkerRead = true
    now += CONVERSATION_WORKERS_POLL_MS
    await runScheduledPoll()
    expect(emitted.at(-1)).toMatchObject({
      kind: 'workers',
      running: true,
      open: 1,
      active: 0,
      tasks: 0
    })
  })
})
