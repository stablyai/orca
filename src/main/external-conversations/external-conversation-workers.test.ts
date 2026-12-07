import { describe, expect, it, vi } from 'vitest'
import { CONNECTOR_CLOUD_WORKERS_STATUS_FEATURE } from '../../shared/connector-cloud-features'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { ConnectorActiveConversations } from '../connector-cloud/connector-active-conversations'
import { toConnectorEvent } from '../connector-cloud/connector-event-wire'
import { connectorSnapshot } from '../connector-cloud/connector-snapshot'
import type { ConversationEvent } from './external-conversation-events'
import type { LinkedConversation } from './external-conversation-links'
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
      active: 2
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
    expect(activities?.get(homeLink.sessionId)).toEqual({ activity: 'none', open: 0, active: 0 })

    const tracker = new ConversationWorkers({
      workerActivities: (links) => conversationWorkerActivities({ workers: { read } }, links),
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
      workerActivities: (links) =>
        conversationWorkerActivities(
          { workers: { read: async () => new Map([[link.sessionId, currentWorkers]]) } },
          links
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
      workers: { open: 2, active: 2 }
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
      workerActivities: (links) =>
        conversationWorkerActivities(
          { workers: { read: async () => new Map([[link.sessionId, currentWorkers]]) } },
          links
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
      workerActivities: (links) =>
        conversationWorkerActivities(
          { workers: { read: async () => new Map([[link.sessionId, currentWorkers]]) } },
          links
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
      workers: { open: 1, active: 1 }
    })

    // 1 hour later (6 hours from original start): cap expires open to 0.
    now += 60 * 60 * 1000
    await tracker.check(link.paneKey, 'poll')
    expect(emitted.at(-1)).toMatchObject({ kind: 'workers', running: false, open: 0, active: 0 })
  })

  it('gates { open, active } behind workers.status for new vs old cloud compatibility', () => {
    const link = makeLink()
    const event: ConversationEvent = {
      kind: 'workers',
      conversation: { source: 'slack', externalId: link.externalId },
      paneKey: link.paneKey,
      worktreeId: 'wt-1',
      running: true,
      open: 2,
      active: 1
    }

    // New desktop + new cloud (lists workers.status); preserves event.running on idle open workers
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
      active: 1
    })
    expect(
      toConnectorEvent(
        { ...event, running: false, open: 1, active: 0 },
        new Set(['workers', CONNECTOR_CLOUD_WORKERS_STATUS_FEATURE])
      )
    ).toMatchObject({ running: false, open: 1, active: 0 })

    // New desktop + old cloud (lists only legacy workers)
    const toOld = toConnectorEvent(event, new Set(['workers']))
    expect(toOld).toEqual({
      kind: 'workers',
      conversation: { source: 'slack', externalId: link.externalId },
      paneKey: link.paneKey,
      running: true
    })
    expect('open' in toOld!).toBe(false)
    expect('active' in toOld!).toBe(false)

    // Snapshot includes workers counts only when cloud lists workers.status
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
          activeAt: START,
          workersRunning: false,
          workers: { open: 1, active: 0 }
        }
      ]
    }
    const snapNew = connectorSnapshot(
      rawSnapshot,
      START,
      new Set([CONNECTOR_CLOUD_WORKERS_STATUS_FEATURE])
    )
    expect(snapNew.snapshot.conversations[0]?.workers).toEqual({ open: 1, active: 0 })

    const snapOld = connectorSnapshot(rawSnapshot, START, new Set(['workers']))
    expect(snapOld.snapshot.conversations[0]?.workers).toBeUndefined()

    // Active conversation tracker stays non-idle while waiting workers are open
    const active = new ConnectorActiveConversations()
    active.observe({ ...event, running: false, open: 1, active: 0 })
    expect(active.idle).toBe(false)
    active.observe({ ...event, running: false, open: 0, active: 0 })
    expect(active.idle).toBe(true)
  })
})
