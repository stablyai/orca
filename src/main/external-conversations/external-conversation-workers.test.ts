import { describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { RuntimeClientEvent } from '../../shared/remote-runtime/session-graph/runtime-client-events'
import type { LinkedConversation } from './external-conversation-links'
import {
  CONVERSATION_WORKERS_MAX_RUNNING_MS,
  CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS,
  CONVERSATION_WORKERS_POLL_MS,
  ConversationWorkers,
  conversationWorkerActivities,
  type ConversationWorkerFact,
  type ConversationWorkersEventHandlers
} from './external-conversation-workers'
import type { ConversationEvent } from './external-conversation-events'
import type { ConversationBots } from './external-conversation-bots'
import { runtimeConversationWorkersHost } from './runtime-conversation-workers-host'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

function makeLinked(sessionId: string, paneKey = `chat:${sessionId}`): LinkedConversation {
  const link: ExternalConversationLink = {
    source: 'slack',
    externalId: `thread-${sessionId}`,
    paneKey,
    sessionId,
    agent: 'codex',
    createdAt: 1_000
  }
  return {
    workspace: { worktreeId: 'wt-1', sshHostId: null },
    link
  }
}

class FakeClock {
  current = 10_000
  private nextId = 1
  readonly timers = new Map<number, { dueAt: number; delayMs: number; run: () => void }>()
  scheduledCount = 0
  firedCount = 0

  now = (): number => this.current

  setTimer = (run: () => void, delayMs: number): { cancel: () => void } => {
    const id = this.nextId++
    this.scheduledCount++
    this.timers.set(id, { dueAt: this.current + delayMs, delayMs, run })
    return {
      cancel: () => {
        this.timers.delete(id)
      }
    }
  }

  advance(ms: number): void {
    const target = this.current + ms
    while (true) {
      let earliestId: number | null = null
      let earliestDue = Infinity
      for (const [id, timer] of this.timers) {
        if (timer.dueAt <= target && timer.dueAt < earliestDue) {
          earliestDue = timer.dueAt
          earliestId = id
        }
      }
      if (earliestId === null) {
        break
      }
      const timer = this.timers.get(earliestId)!
      this.timers.delete(earliestId)
      this.current = timer.dueAt
      this.firedCount++
      timer.run()
    }
    this.current = target
  }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve()
  }
}

function createHarness(
  links: LinkedConversation[],
  bots?: ConversationBots,
  subscribe?: ReturnType<typeof runtimeConversationWorkersHost>['subscribe']
) {
  const clock = new FakeClock()
  const byPane = new Map(links.map((entry) => [entry.link.paneKey, entry]))
  const bySession = new Map<string, LinkedConversation[]>()
  for (const entry of links) {
    const list = bySession.get(entry.link.sessionId) ?? []
    list.push(entry)
    bySession.set(entry.link.sessionId, list)
  }

  const workersBySession = new Map<string, ConversationWorkerFact[]>()
  const readCalls: string[][] = []
  let failReads = false
  let readGate: (() => Promise<void>) | null = null
  let handlers: ConversationWorkersEventHandlers | null = null
  const subscribeDisposed = vi.fn()
  const ptyListeners = new Map<string, Set<() => void>>()
  const events: ConversationEvent[] = []

  const host = {
    bots,
    workers: {
      read: async (sessionIds: readonly string[]) => {
        readCalls.push([...sessionIds])
        const snapshot = new Map(
          sessionIds.map((id) => [id, [...(workersBySession.get(id) ?? [])]])
        )
        if (readGate) {
          const gate = readGate
          readGate = null
          await gate()
        }
        if (failReads) {
          throw new Error('transport_timeout')
        }
        return snapshot
      },
      subscribe: (nextHandlers: ConversationWorkersEventHandlers) => {
        handlers = nextHandlers
        return () => {
          handlers = null
          subscribeDisposed()
        }
      },
      subscribePtyExit: (ptyId: string, onExit: () => void) => {
        let set = ptyListeners.get(ptyId)
        if (!set) {
          set = new Set()
          ptyListeners.set(ptyId, set)
        }
        set.add(onExit)
        return () => {
          set?.delete(onExit)
          if (set?.size === 0) {
            ptyListeners.delete(ptyId)
          }
        }
      }
    }
  }

  const workers = new ConversationWorkers({
    now: clock.now,
    setTimer: clock.setTimer,
    workerActivities: (reqLinks) => conversationWorkerActivities(host, reqLinks),
    linkedFor: (paneKey) => byPane.get(paneKey) ?? null,
    linkedForSession: (sessionId) => bySession.get(sessionId) ?? [],
    subscribe: subscribe ?? host.workers.subscribe,
    subscribePtyExit: (ptyId, onExit) => host.workers.subscribePtyExit(ptyId, onExit),
    emit: (event) => events.push(event)
  })

  return {
    clock,
    workers,
    workersBySession,
    byPane,
    readCalls,
    events,
    ptyListeners,
    subscribeDisposed,
    setFailReads: (value: boolean) => {
      failReads = value
    },
    pauseNextRead: () => {
      let release!: () => void
      const wait = new Promise<void>((resolve) => {
        release = resolve
      })
      readGate = () => wait
      return release
    },
    getHandlers: () => handlers,
    emitPtyExit: (ptyId: string) => {
      const listeners = [...(ptyListeners.get(ptyId) ?? [])]
      ptyListeners.delete(ptyId)
      for (const listener of listeners) {
        listener()
      }
    }
  }
}

describe('ConversationWorkers (event-driven lifecycle, deadlines, and scoped remote fallback)', () => {
  it('updates live local terminal wait/resume/exit via events with zero recurring poll wakeups', async () => {
    const conv = makeLinked('s-local')
    const harness = createHarness([conv])
    const stop = harness.workers.start()

    harness.workersBySession.set('s-local', [
      {
        state: 'working',
        activity: 'working',
        pendingQuestion: false,
        host: 'local',
        paneKey: 'term:worker-1',
        ptyId: 'pty-1'
      }
    ])

    await harness.workers.check(conv.link.paneKey, 'turn-ended')
    expect(harness.events).toEqual([
      expect.objectContaining({ kind: 'workers', paneKey: conv.link.paneKey, running: true })
    ])
    expect(harness.ptyListeners.has('pty-1')).toBe(true)
    expect(harness.getHandlers()?.isWatchingPane('term:worker-1')).toBe(true)

    // Advance 1 hour: zero recurring 10s poll wakeups and zero reads for local worker.
    const readsBeforeIdle = harness.readCalls.length
    harness.clock.advance(60 * 60 * 1000)
    await flushMicrotasks()
    expect(harness.readCalls.length).toBe(readsBeforeIdle)
    expect(harness.clock.firedCount).toBe(0)

    // Live transition: worker waits -> clears running without settling.
    harness.workersBySession.set('s-local', [
      {
        state: 'working',
        activity: 'waiting',
        pendingQuestion: false,
        host: 'local',
        paneKey: 'term:worker-1',
        ptyId: 'pty-1'
      }
    ])
    harness.getHandlers()!.onPaneChanged('term:worker-1')
    await flushMicrotasks()
    expect(harness.events.at(-1)).toMatchObject({ kind: 'workers', running: false })

    // Live transition: worker resumes -> sets running true again.
    harness.workersBySession.set('s-local', [
      {
        state: 'working',
        activity: 'working',
        pendingQuestion: false,
        host: 'local',
        paneKey: 'term:worker-1',
        ptyId: 'pty-1'
      }
    ])
    harness.getHandlers()!.onPaneChanged('term:worker-1')
    await flushMicrotasks()
    expect(harness.events.at(-1)).toMatchObject({ kind: 'workers', running: true })

    // Observed PTY exit clears running promptly and unsubscribes PTY exit + deadline timers.
    harness.workersBySession.set('s-local', [
      { state: 'stopped', activity: 'unknown', pendingQuestion: false, host: 'local' }
    ])
    harness.emitPtyExit('pty-1')
    await flushMicrotasks()
    expect(harness.events.at(-1)).toMatchObject({ kind: 'workers', running: false })
    expect(harness.ptyListeners.size).toBe(0)
    expect(harness.clock.timers.size).toBe(0)

    stop()
    harness.workers.clear()
    expect(harness.subscribeDisposed).toHaveBeenCalledTimes(1)
  })

  it('tracks structured chat worker lifecycle transitions and follow-up resumption after >6h', async () => {
    const conv = makeLinked('s-chat')
    const harness = createHarness([conv])
    harness.workers.start()

    harness.workersBySession.set('s-chat', [
      {
        state: 'working',
        activity: 'working',
        pendingQuestion: false,
        host: 'local',
        paneKey: 'chat:worker-chat-1',
        chatSessionId: 'worker-chat-1'
      }
    ])
    await harness.workers.check(conv.link.paneKey, 'turn-ended')
    expect(harness.getHandlers()?.isWatchingChatSession('worker-chat-1')).toBe(true)
    expect(harness.events.at(-1)).toMatchObject({ kind: 'workers', running: true })

    // Structured chat closes/settles -> clears immediately.
    harness.workersBySession.set('s-chat', [])
    harness.getHandlers()!.onChatSessionChanged('worker-chat-1')
    await flushMicrotasks()
    expect(harness.events.at(-1)).toMatchObject({ kind: 'workers', running: false })
    expect(harness.getHandlers()?.isWatchingChatSession('worker-chat-1')).toBe(false)

    // 7 hours later, a follow-up dispatch starts on a reused worker via durable session notice.
    harness.clock.advance(7 * 60 * 60 * 1000)
    harness.workersBySession.set('s-chat', [
      {
        state: 'working',
        activity: 'working',
        pendingQuestion: false,
        host: 'local',
        paneKey: 'chat:worker-chat-1',
        chatSessionId: 'worker-chat-1'
      }
    ])
    harness.getHandlers()!.onSessionWorkersChanged('s-chat')
    await flushMicrotasks()
    expect(harness.events.at(-1)).toMatchObject({ kind: 'workers', running: true })
    // Fresh 6h window armed (not immediately expired by old since).
    expect(harness.workers.runningOf(conv.link.paneKey)).toBe(true)
  })

  it('preserves startup watch first answer even when no worker remains', async () => {
    const conv = makeLinked('s-startup')
    const harness = createHarness([conv])
    harness.workers.start()

    harness.workersBySession.set('s-startup', [])
    harness.workers.watched([{ paneKey: conv.link.paneKey, activeAt: harness.clock.now() }])
    await flushMicrotasks()
    expect(harness.events).toEqual([
      expect.objectContaining({ kind: 'workers', paneKey: conv.link.paneKey, running: false })
    ])
    expect(harness.clock.timers.size).toBe(0)
  })

  it('enforces one-shot 15m unverifiable and 6h overall deadlines, canceling/rearming on transitions', async () => {
    const conv = makeLinked('s-deadlines')
    const harness = createHarness([conv])
    harness.workers.start()

    // Start unverifiable -> 15m one-shot deadline armed.
    harness.workersBySession.set('s-deadlines', [
      {
        state: 'unverifiable',
        activity: 'unknown',
        pendingQuestion: false,
        host: 'local',
        remoteHostId: 'ssh-1',
        paneKey: 'term:ssh-worker'
      }
    ])
    await harness.workers.check(conv.link.paneKey, 'turn-ended')
    expect(harness.events.at(-1)).toMatchObject({ kind: 'workers', running: true })

    // Recover to working after 10 minutes -> 15m timer canceled and rearmed for 6h overall cap.
    harness.clock.advance(10 * 60 * 1000)
    harness.workersBySession.set('s-deadlines', [
      {
        state: 'working',
        activity: 'working',
        pendingQuestion: false,
        host: 'local',
        remoteHostId: 'ssh-1',
        paneKey: 'term:ssh-worker'
      }
    ])
    harness.getHandlers()!.onRemoteHostReconnected('ssh-1')
    await flushMicrotasks()
    expect(harness.workers.runningOf(conv.link.paneKey)).toBe(true)

    // Passing the original 15m mark does NOT expire because it recovered to working.
    harness.clock.advance(10 * 60 * 1000)
    await flushMicrotasks()
    expect(harness.workers.runningOf(conv.link.paneKey)).toBe(true)

    // Become unverifiable again (via transport failure / unread) -> starts fresh 15m bound.
    harness.setFailReads(true)
    harness.getHandlers()!.onPaneChanged('term:ssh-worker')
    await flushMicrotasks()
    expect(harness.workers.runningOf(conv.link.paneKey)).toBe(true)

    harness.clock.advance(CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS)
    await flushMicrotasks()
    expect(harness.events.at(-1)).toMatchObject({ kind: 'workers', running: false })
    expect(harness.clock.timers.size).toBe(0)

    // New turn-ended restarts the 6h overall cap.
    harness.setFailReads(false)
    harness.workersBySession.set('s-deadlines', [
      {
        state: 'working',
        activity: 'working',
        pendingQuestion: false,
        host: 'local',
        paneKey: 'term:ssh-worker'
      }
    ])
    await harness.workers.check(conv.link.paneKey, 'turn-ended')
    expect(harness.events.at(-1)).toMatchObject({ kind: 'workers', running: true })

    const readsBefore6h = harness.readCalls.length
    harness.clock.advance(CONVERSATION_WORKERS_MAX_RUNNING_MS)
    await flushMicrotasks()
    expect(harness.events.at(-1)).toMatchObject({ kind: 'workers', running: false })
    expect(harness.readCalls.length).toBe(readsBefore6h)
    expect(harness.clock.timers.size).toBe(0)
  })

  it('scopes remote fallback polling strictly to remote workers lacking push notices and reconciles on reconnect', async () => {
    const localConv = makeLinked('s-local')
    const remoteConv = makeLinked('s-remote')
    const harness = createHarness([localConv, remoteConv])
    harness.workers.start()

    harness.workersBySession.set('s-local', [
      {
        state: 'working',
        activity: 'working',
        pendingQuestion: false,
        host: 'local',
        paneKey: 'term:local-1'
      }
    ])
    harness.workersBySession.set('s-remote', [
      {
        state: 'working',
        activity: 'working',
        pendingQuestion: false,
        host: 'remote',
        remoteHostId: 'env-old-host',
        needsRemotePoll: true
      }
    ])

    await Promise.all([
      harness.workers.check(localConv.link.paneKey, 'turn-ended'),
      harness.workers.check(remoteConv.link.paneKey, 'turn-ended')
    ])
    harness.readCalls.length = 0

    // After 10s, ONLY the remote conversation is polled; the local conversation is never polled.
    harness.clock.advance(CONVERSATION_WORKERS_POLL_MS)
    await flushMicrotasks()
    expect(harness.readCalls).toEqual([['s-remote']])

    // Reconnect for env-old-host reconciles ONLY s-remote.
    harness.readCalls.length = 0
    harness.workersBySession.set('s-remote', [])
    harness.getHandlers()!.onRemoteHostReconnected('env-old-host')
    await flushMicrotasks()
    expect(harness.readCalls).toEqual([['s-remote']])
    expect(harness.events.at(-1)).toMatchObject({
      kind: 'workers',
      paneKey: remoteConv.link.paneKey,
      running: false
    })

    // Once the remote worker settles, recurring remote poll stops completely (0 polls over 5 minutes).
    harness.readCalls.length = 0
    harness.clock.advance(5 * 60 * 1000)
    await flushMicrotasks()
    expect(harness.readCalls).toEqual([])
  })

  it('re-checks when a pane status transitions while an initial read is in flight', async () => {
    const conv = makeLinked('s-race')
    const harness = createHarness([conv])
    harness.workers.start()

    harness.workersBySession.set('s-race', [
      {
        state: 'working',
        activity: 'working',
        pendingQuestion: false,
        host: 'local',
        paneKey: 'term:w-race'
      }
    ])
    const releaseRead = harness.pauseNextRead()
    const checkPromise = harness.workers.check(conv.link.paneKey, 'turn-ended')
    await flushMicrotasks()

    // While read is in flight, the worker transitions to waiting before watches register term:w-race.
    expect(harness.getHandlers()!.isReading?.()).toBe(true)
    harness.workersBySession.set('s-race', [
      {
        state: 'working',
        activity: 'waiting',
        pendingQuestion: false,
        host: 'local',
        paneKey: 'term:w-race'
      }
    ])
    harness.getHandlers()!.noteDirtyPane?.('term:w-race')

    releaseRead()
    await checkPromise
    await flushMicrotasks()
    expect(harness.events.at(-1)).toMatchObject({ kind: 'workers', running: false })
  })

  it('does not leak watches or emit workers when drop() runs during an in-flight read', async () => {
    const conv = makeLinked('s-drop')
    const harness = createHarness([conv])
    harness.workers.start()

    harness.workersBySession.set('s-drop', [
      {
        state: 'working',
        activity: 'working',
        pendingQuestion: false,
        host: 'local',
        paneKey: 'term:w-drop',
        ptyId: 'pty-drop'
      }
    ])
    const releaseRead = harness.pauseNextRead()
    const checkPromise = harness.workers.check(conv.link.paneKey, 'event')
    await flushMicrotasks()

    // Chat unlinks while read is in flight.
    harness.byPane.delete(conv.link.paneKey)
    harness.workers.drop(conv.link.paneKey)

    releaseRead()
    await checkPromise
    await flushMicrotasks()
    expect(harness.events).toEqual([])
    expect(harness.ptyListeners.size).toBe(0)
    expect(harness.clock.timers.size).toBe(0)
  })

  it('arms a one-shot staleness wake so a silently hung terminal decays to unverifiable and clears at 15m', async () => {
    const conv = makeLinked('s-stale')
    const harness = createHarness([conv])
    harness.workers.start()

    const staleAt = harness.clock.now() + 30 * 60 * 1000
    harness.workersBySession.set('s-stale', [
      {
        state: 'working',
        activity: 'working',
        pendingQuestion: false,
        host: 'local',
        paneKey: 'term:w-stale',
        statusExpiresAt: staleAt
      }
    ])
    await harness.workers.check(conv.link.paneKey, 'turn-ended')
    expect(harness.events.at(-1)).toMatchObject({ kind: 'workers', running: true })

    // When status goes stale at 30m, one-shot staleness wake triggers one read -> unverifiable -> 15m cap.
    harness.workersBySession.set('s-stale', [
      {
        state: 'unverifiable',
        activity: 'unknown',
        pendingQuestion: false,
        host: 'local',
        paneKey: 'term:w-stale'
      }
    ])
    harness.clock.advance(30 * 60 * 1000)
    await flushMicrotasks()
    expect(harness.workers.runningOf(conv.link.paneKey)).toBe(true)

    harness.clock.advance(CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS)
    await flushMicrotasks()
    expect(harness.events.at(-1)).toMatchObject({ kind: 'workers', running: false })
    expect(harness.clock.timers.size).toBe(0)
  })

  it.each([true, false])('backs off unread staleness reads (recovers: %s)', async (recovers) => {
    const conv = makeLinked('s-unread-stale')
    const harness = createHarness([conv])
    harness.workers.start()

    const staleAt = harness.clock.now() + 1_000
    harness.workersBySession.set('s-unread-stale', [
      {
        state: 'working',
        activity: 'working',
        pendingQuestion: false,
        host: 'local',
        paneKey: 'term:w-unread',
        statusExpiresAt: staleAt
      }
    ])
    await harness.workers.check(conv.link.paneKey, 'turn-ended')
    harness.readCalls.length = 0

    // When the staleness timer fires and the read fails ('unread'), it must NOT rearm a 0ms retry loop.
    harness.setFailReads(true)
    harness.clock.advance(1_000)
    await flushMicrotasks()
    expect(harness.readCalls.length).toBe(1)

    if (recovers) {
      harness.setFailReads(false)
      harness.workersBySession.set('s-unread-stale', [
        { state: 'working', activity: 'working', pendingQuestion: false, paneKey: 'term:w-unread' }
      ])
    }
    harness.clock.advance(9_999)
    await flushMicrotasks()
    expect(harness.readCalls.length).toBe(1)
    harness.clock.advance(1)
    await flushMicrotasks()
    expect(harness.readCalls.length).toBe(2)
    expect(harness.workers.runningOf(conv.link.paneKey)).toBe(true)

    harness.clock.advance(CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS)
    await flushMicrotasks()
    expect(harness.events.at(-1)).toMatchObject({ kind: 'workers', running: recovers })
  })

  it('clears the worker indicator when its bot is paused', async () => {
    let onClientEvent: ((event: RuntimeClientEvent) => void) | undefined
    const runtime = {
      onClientEvent: (listener: (event: RuntimeClientEvent) => void) => {
        onClientEvent = listener
        return () => {
          onClientEvent = undefined
        }
      },
      onOrchestrationEnvironmentVerified: () => () => {},
      subscribeAgentStatusRowChanges: () => () => {}
    } satisfies Pick<
      OrcaRuntimeService,
      'onClientEvent' | 'onOrchestrationEnvironmentVerified' | 'subscribeAgentStatusRowChanges'
    >
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the event subscriptions are exercised.
    const subscribe = runtimeConversationWorkersHost(runtime as OrcaRuntimeService).subscribe
    const conv = makeLinked('paused-bot')
    conv.link.bot = { botId: 'bot-1', kind: 'bot' }
    let paused = false
    const harness = createHarness(
      [conv],
      {
        refusal: () => (paused ? 'bot_paused' : null),
        open: () => Promise.reject(new Error('unused')),
        workLinks: async () => []
      },
      subscribe
    )
    const stop = harness.workers.start()
    harness.workersBySession.set(conv.link.sessionId, [
      { state: 'working', activity: 'working', pendingQuestion: false }
    ])
    await harness.workers.check(conv.link.paneKey, 'turn-ended')
    expect(harness.workers.runningOf(conv.link.paneKey)).toBe(true)

    paused = true
    onClientEvent?.({ type: 'botsChanged', botIds: ['bot-1'], kinds: ['bot'] })
    await flushMicrotasks()
    expect(harness.events.at(-1)).toMatchObject({ kind: 'workers', running: false })
    stop()
  })
})

describe('runtimeConversationWorkersHost', () => {
  it('filters heartbeat-only status noise, edge-triggers SSH reconnects, and disposes cleanly', () => {
    let clientListener: ((event: RuntimeClientEvent) => void) | null = null
    let verifiedListener: ((environmentId: string) => void) | null = null
    let statusRowListener: ((paneKey: string) => void) | null = null
    const unsubClient = vi.fn(() => {
      clientListener = null
    })
    const unsubVerified = vi.fn(() => {
      verifiedListener = null
    })
    const unsubStatusRow = vi.fn(() => {
      statusRowListener = null
    })
    const unsubPtyExit = vi.fn()

    let currentRow: AgentStatusIpcPayload = {
      paneKey: 'term:w1',
      agentType: 'codex',
      state: 'working',
      stateStartedAt: 1_000,
      receivedAt: Date.now()
    } as AgentStatusIpcPayload

    const runtime = {
      onClientEvent: vi.fn((listener: (event: RuntimeClientEvent) => void) => {
        clientListener = listener
        return unsubClient
      }),
      onOrchestrationEnvironmentVerified: vi.fn((listener: (envId: string) => void) => {
        verifiedListener = listener
        return unsubVerified
      }),
      subscribeAgentStatusRowChanges: vi.fn((listener: (paneKey: string) => void) => {
        statusRowListener = listener
        return unsubStatusRow
      }),
      readAgentStatusOfPanes: vi.fn((panes: readonly string[]) =>
        panes.includes('term:w1') ? [currentRow] : []
      ),
      getOrchestrationDb: vi.fn(() => ({})),
      subscribeToPtyExit: vi.fn(() => unsubPtyExit)
    } as unknown as OrcaRuntimeService

    const host = runtimeConversationWorkersHost(runtime)
    const onSessionWorkersChanged = vi.fn()
    const onPaneChanged = vi.fn()
    const onChatSessionChanged = vi.fn()
    const onRemoteHostReconnected = vi.fn()

    const dispose = host.subscribe!({
      onSessionWorkersChanged,
      onPaneChanged,
      onChatSessionChanged,
      onRemoteHostReconnected,
      isWatchingPane: (paneKey) => paneKey === 'term:w1',
      isWatchingChatSession: () => false
    })

    // Unwatched pane ignored without reading status.
    statusRowListener!('term:other')
    expect(onPaneChanged).not.toHaveBeenCalled()

    // First watched mutation wakes; subsequent heartbeat-only mutation with same signature is ignored.
    statusRowListener!('term:w1')
    expect(onPaneChanged).toHaveBeenCalledTimes(1)
    currentRow = { ...currentRow, receivedAt: Date.now() + 500 }
    statusRowListener!('term:w1')
    expect(onPaneChanged).toHaveBeenCalledTimes(1)

    // Real state transition wakes.
    currentRow = { ...currentRow, state: 'waiting', stateStartedAt: 2_000 }
    statusRowListener!('term:w1')
    expect(onPaneChanged).toHaveBeenCalledTimes(2)

    // Unrelated durable session notice must NOT clear heartbeat suppression for term:w1.
    clientListener!({ type: 'orchestrationSessionWorkersChanged', sessionId: 'unrelated-session' })
    currentRow = { ...currentRow, receivedAt: Date.now() + 1_000 }
    statusRowListener!('term:w1')
    expect(onPaneChanged).toHaveBeenCalledTimes(2)

    // First disconnect of a pre-connected SSH target (before any connected event) still notifies.
    clientListener!({
      type: 'sshStateChanged',
      targetId: 'ssh-preconnected',
      state: {
        targetId: 'ssh-preconnected',
        status: 'disconnected',
        error: null,
        reconnectAttempt: 0
      }
    })
    expect(onRemoteHostReconnected).toHaveBeenCalledWith('ssh-preconnected')
    onRemoteHostReconnected.mockClear()

    // SSH reconnect fires only on non-connected -> connected edges.
    clientListener!({
      type: 'sshStateChanged',
      targetId: 'ssh-a',
      state: { targetId: 'ssh-a', status: 'connected', error: null, reconnectAttempt: 0 }
    })
    clientListener!({
      type: 'sshStateChanged',
      targetId: 'ssh-a',
      state: { targetId: 'ssh-a', status: 'connected', error: null, reconnectAttempt: 0 }
    })
    expect(onRemoteHostReconnected).toHaveBeenCalledTimes(1)
    expect(onRemoteHostReconnected).toHaveBeenLastCalledWith('ssh-a')

    clientListener!({
      type: 'sshStateChanged',
      targetId: 'ssh-a',
      state: { targetId: 'ssh-a', status: 'disconnected', error: null, reconnectAttempt: 0 }
    })
    // Disconnect edge notifies so affected SSH workers arm their 15m unverifiable bound.
    expect(onRemoteHostReconnected).toHaveBeenCalledTimes(2)
    clientListener!({
      type: 'sshStateChanged',
      targetId: 'ssh-a',
      state: { targetId: 'ssh-a', status: 'connected', error: null, reconnectAttempt: 0 }
    })
    expect(onRemoteHostReconnected).toHaveBeenCalledTimes(3)

    // Paired environment verified triggers reconnect reconciliation.
    verifiedListener!('env-paired-1')
    expect(onRemoteHostReconnected).toHaveBeenCalledTimes(4)
    expect(onRemoteHostReconnected).toHaveBeenLastCalledWith('env-paired-1')

    // Durable session worker change forwards sessionId.
    clientListener!({ type: 'orchestrationSessionWorkersChanged', sessionId: 'sess-1' })
    expect(onSessionWorkersChanged).toHaveBeenCalledWith('sess-1')

    dispose()
    expect(unsubClient).toHaveBeenCalledTimes(1)
    expect(unsubVerified).toHaveBeenCalledTimes(1)
    expect(unsubStatusRow).toHaveBeenCalledTimes(1)
  })
})
