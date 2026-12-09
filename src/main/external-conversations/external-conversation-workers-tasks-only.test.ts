import { describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { chatPaneKey } from './external-conversation-chat'
import { ChatTurns } from './external-conversation-chat-turns'
import type { ConversationEvent } from './external-conversation-events'
import type { LinkedConversation } from './external-conversation-links'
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
})
