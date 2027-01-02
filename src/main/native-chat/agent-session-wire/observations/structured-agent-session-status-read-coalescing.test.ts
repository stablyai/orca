import { describe, expect, it, vi } from 'vitest'
import type {
  JournalObserverRead,
  JournalObserverResult,
  JournalWorkAuthority
} from '../../agent-session-journal/status/journal-observer-read'
import type { SqlAgentSessionJournal } from '../../agent-session-journal/store/journal-sql-store'
import type {
  JournalSqlWorkRead,
  JournalSqlWorkResult
} from '../../agent-session-journal/current-work/journal-work-read'
import { compactAgentStatusLine } from '#shared/agent-status/presentation/agent-compact-status'
import { StructuredAgentSessionClientDelivery } from '../publication/subscribers/structured-agent-session-client-delivery'
import { StructuredAgentSessionJournalProjections } from './structured-agent-session-status-journal-projection'
import { StructuredAgentSessionStatusFeed } from './structured-agent-session-status-feed'
import type { StatusFeedSession } from './structured-agent-session-status-feed-deps'

function makeAuthority(): JournalWorkAuthority {
  return {
    handle: 'handle-1',
    record: null,
    ended: undefined,
    replaced: undefined,
    child: undefined,
    handingOver: [],
    continuingUnadmitted: [],
    finalizing: [],
    openedThrough: { epoch: 'epoch-1', sequence: 0 },
    reopenFloor: null,
    operationalRevision: 0,
    stopRevision: 0,
    stop: null
  }
}

function makeWorkState(working: boolean): JournalObserverResult['work'] {
  return {
    liveFence: null,
    allowsObservation: true,
    working,
    commandAdmission: {
      promptPending: false,
      owesSend: false,
      handoverOwesSend: false
    },
    owesAnySend: false,
    owedEnteredSubmissions: [],
    owedSendingSubmissions: [],
    activeTurn: null,
    latestTurn: null,
    actionablePrompts: [],
    restatedSubmissions: [],
    viewKey: `view:${working}`,
    workViewKey: `work:${working}`
  }
}

function makeObserverResult(
  sequence: number,
  authority: JournalWorkAuthority
): JournalObserverResult {
  return {
    cursor: { epoch: 'epoch-1', sequence },
    physicalCursor: { epoch: 'epoch-1', sequence },
    lastActivityAt: 1_000 + sequence,
    authority,
    state: {
      summary: {
        status: sequence >= 20 ? 'idle' : 'working',
        latestPrompt: ''
      },
      latestRequest: null,
      pendingPromptIds: [],
      owesWork: false
    },
    work: makeWorkState(sequence < 20),
    usageLimitCut: null,
    indicators: {
      acceptedSendKey: '',
      firstInputSubmissionKey: null,
      submissionCount: 0,
      stopping: false
    }
  }
}

function makeWorkResult(
  sequence: number,
  authority: JournalSqlWorkRead['authority']
): JournalSqlWorkResult {
  return {
    cursor: { epoch: 'epoch-1', sequence },
    physicalCursor: { epoch: 'epoch-1', sequence },
    authority,
    result: {
      kind: 'state',
      state: makeWorkState(true)
    }
  }
}

function createFakeJournal() {
  let sequence = 1
  let inFlightObserver = 0
  let maxConcurrentObserver = 0
  const observerDeferreds: {
    input: JournalObserverRead
    snapshotSequence: number
    deferred: PromiseWithResolvers<JournalObserverResult>
  }[] = []
  const workDeferreds: {
    input: JournalSqlWorkRead
    signal?: AbortSignal
    deferred: PromiseWithResolvers<JournalSqlWorkResult>
  }[] = []

  const journal = {
    isClosed: false,
    identity: { sessionId: 'chat-1' },
    commitsInFlight: 0,
    cursor: () => ({ epoch: 'epoch-1', sequence }),
    physicalCursor: () => ({ epoch: 'epoch-1', sequence }),
    openingCursor: () => ({ epoch: 'epoch-1', sequence: 0 }),
    observationHandle: () => 'handle-1',
    reopenFloor: () => null,
    stopMarks: {
      revision: () => 0,
      latest: async () => null,
      withCurrentSettlement: (stop: null) => stop
    },
    reads: {
      observer: vi.fn((input: JournalObserverRead) => {
        inFlightObserver += 1
        maxConcurrentObserver = Math.max(maxConcurrentObserver, inFlightObserver)
        const deferred = Promise.withResolvers<JournalObserverResult>()
        observerDeferreds.push({ input, snapshotSequence: sequence, deferred })
        return deferred.promise.finally(() => {
          inFlightObserver -= 1
        })
      }),
      work: vi.fn((input: JournalSqlWorkRead, options?: { signal?: AbortSignal }) => {
        const deferred = Promise.withResolvers<JournalSqlWorkResult>()
        options?.signal?.addEventListener('abort', () => deferred.reject(options.signal?.reason), {
          once: true
        })
        workDeferreds.push({ input, signal: options?.signal, deferred })
        return deferred.promise
      })
    }
  }

  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake implements the exact journal projection surface read by status feed and projections.
    journal: journal as unknown as SqlAgentSessionJournal,
    setSequence: (next: number) => {
      sequence = next
    },
    getSequence: () => sequence,
    observerDeferreds,
    workDeferreds,
    maxConcurrentObserver: () => maxConcurrentObserver,
    observerReadCount: () => journal.reads.observer.mock.calls.length,
    workReadCount: () => journal.reads.work.mock.calls.length
  }
}

describe('status observer and work read coalescing', () => {
  it('serializes direct readSql callers when cursor advances so stale reads are skipped', async () => {
    const fake = createFakeJournal()
    const projections = new StructuredAgentSessionJournalProjections()
    const invalidated = vi.fn()

    const callAt = (pinnedSeq: number) =>
      projections.readSql(
        fake.journal,
        () =>
          fake.getSequence() === pinnedSeq ? { authority: makeAuthority(), contextId: null } : null,
        invalidated
      )

    fake.setSequence(1)
    const p1 = callAt(1)
    await vi.waitFor(() => expect(fake.observerReadCount()).toBe(1))

    // Advance through 2 -> 3 -> 4 while read #1 is still running.
    fake.setSequence(2)
    const p2 = callAt(2)
    fake.setSequence(3)
    const p3 = callAt(3)
    fake.setSequence(4)
    const p4 = callAt(4)

    // Still only 1 observer read in flight.
    expect(fake.observerReadCount()).toBe(1)
    expect(fake.maxConcurrentObserver()).toBe(1)

    const first = fake.observerDeferreds[0]!
    first.deferred.resolve(makeObserverResult(1, first.input.authority))

    // Stale intermediate callers (2 and 3) see null capture and exit without firing SQLite reads.
    await vi.waitFor(() => expect(fake.observerReadCount()).toBe(2))
    expect(fake.maxConcurrentObserver()).toBe(1)

    const second = fake.observerDeferreds[1]!
    second.deferred.resolve(makeObserverResult(4, second.input.authority))

    expect(await p1).toBeNull()
    expect(await p2).toBeNull()
    expect(await p3).toBeNull()
    expect((await p4)?.sequence).toBe(4)
    expect(fake.observerReadCount()).toBe(2)
  })

  it('single-flights concurrent readWorkSql calls and aborts only once every waiter aborts', async () => {
    const fake = createFakeJournal()
    const projections = new StructuredAgentSessionJournalProjections()
    const capture = () => ({ authority: makeAuthority(), contextId: null })

    const c1 = new AbortController()
    const c2 = new AbortController()
    const r1 = projections.readWorkSql(fake.journal, capture, c1.signal)
    const r2 = projections.readWorkSql(fake.journal, capture, c2.signal)

    await vi.waitFor(() => expect(fake.workReadCount()).toBe(1))
    const first = fake.workDeferreds[0]!

    c1.abort(new Error('first aborted'))
    await expect(r1).rejects.toThrow('first aborted')
    expect(first.signal?.aborted).toBe(false)

    first.deferred.resolve(makeWorkResult(1, first.input.authority))
    expect((await r2)?.cursor.sequence).toBe(1)

    // Advance sequence so cache misses, then abort all waiters.
    fake.setSequence(2)
    const a = new AbortController()
    const b = new AbortController()
    const w1 = projections.readWorkSql(fake.journal, capture, a.signal)
    const w2 = projections.readWorkSql(fake.journal, capture, b.signal)
    await vi.waitFor(() => expect(fake.workReadCount()).toBe(2))
    const second = fake.workDeferreds[1]!

    a.abort(new Error('a aborted'))
    await expect(w1).rejects.toThrow('a aborted')
    expect(second.signal?.aborted).toBe(false)

    b.abort(new Error('b aborted'))
    await expect(w2).rejects.toThrow('b aborted')
    expect(second.signal?.aborted).toBe(true)
  })

  it('starts a reopened journal status publish immediately without waiting on the old journal read', async () => {
    const oldFake = createFakeJournal()
    const newFake = createFakeJournal()
    const baseLocation = {
      executionHostId: 'local' as const,
      wslDistro: null,
      workspaceId: 'ws-1',
      workspaceKind: 'git-worktree' as const
    }
    const sessions = new Map<string, StatusFeedSession>([
      [
        'chat-reopen',
        {
          journal: oldFake.journal,
          params: {
            provider: 'claude',
            location: baseLocation
          }
        }
      ]
    ])
    const feed = new StructuredAgentSessionStatusFeed({
      sessions,
      getConversation: () => null,
      now: () => 10_000,
      logger: { warn: vi.fn(), error: vi.fn() }
    })

    oldFake.setSequence(1)
    const oldPublish = feed.publish('chat-reopen', oldFake.journal)
    await vi.waitFor(() => expect(oldFake.observerReadCount()).toBe(1))

    // Simulate close + reopen with a fresh journal while the old reader request is still blocked.
    sessions.set('chat-reopen', {
      journal: newFake.journal,
      params: {
        provider: 'claude',
        location: baseLocation
      }
    })
    newFake.setSequence(25)
    const newPublish = feed.publish('chat-reopen', newFake.journal)
    await vi.waitFor(() => expect(newFake.observerReadCount()).toBe(1))

    const reopened = newFake.observerDeferreds[0]!
    reopened.deferred.resolve(makeObserverResult(25, reopened.input.authority))
    await newPublish
    expect(feed.readPublished('chat-reopen')?.status).toBe('idle')

    // Resolving the stale old read later must not clobber the reopened journal's published status.
    const stale = oldFake.observerDeferreds[0]!
    stale.deferred.resolve(makeObserverResult(1, stale.input.authority))
    await oldPublish
    expect(feed.readPublished('chat-reopen')?.status).toBe('idle')
  })

  it('shows a retry only on its own turn, and drops it on recovery or when the agent dies', async () => {
    const fake = createFakeJournal()
    fake.journal.reads.observer = async (input) => {
      const read = makeObserverResult(1, input.authority)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: status reads only the running turn's id.
      read.work.activeTurn = { turnId: 'turn-b' } as typeof read.work.activeTurn
      return read
    }
    type Delivery = ConstructorParameters<typeof StructuredAgentSessionClientDelivery>
    const child = { phase: 'ready', generation: 'run-1', fence: 1 }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: status publication reads only these fields.
    const session = {
      journal: fake.journal,
      params: { provider: 'codex', location: { executionHostId: 'local', workspaceId: 'ws-1' } },
      child
    } as unknown as NonNullable<ReturnType<Delivery[0]['get']>>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: status publication reads only these dependencies.
    const deps = {
      logger: { warn: vi.fn(), error: vi.fn() },
      adapter: {},
      store: {
        getRecord: () => null,
        getConversation: () => null,
        replacedRuntime: () => undefined
      }
    } as unknown as ReturnType<Delivery[2]>
    const delivery = new StructuredAgentSessionClientDelivery(
      new Map([['chat-1', session]]),
      () => 10_000,
      () => deps,
      { onJournalActivity: () => {} },
      () => {},
      () => {},
      () => null
    )
    const settled = async () => {
      await delivery.publishStatus('chat-1')
      return delivery.readStatusSummary('chat-1')
    }
    const report = async (turnId: string | null) => {
      const retry = { text: 'Reconnecting', retry: { kind: 'connection_error' as const } }
      delivery.subscribers.publish('chat-1', fake.journal, turnId ? { turnId, ...retry } : null)
      await new Promise(setImmediate)
      return delivery.readStatusSummary('chat-1')
    }

    expect(await report('turn-a')).toMatchObject({ status: 'working' })
    expect((await report('turn-a'))?.retrying).toBeUndefined()
    expect((await report('turn-b'))?.retrying).toBe('connection_error')
    expect((await report(null))?.retrying).toBeUndefined()

    expect((await report('turn-b'))?.retrying).toBe('connection_error')
    session.child = null
    delivery.publishGenerationEnded('chat-1')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
    session.child = child as unknown as typeof session.child
    expect((await settled())?.status).toBe('working')
    expect((await settled())?.retrying).toBeUndefined()

    const rowLine = (kind: string) =>
      compactAgentStatusLine({
        entry: {
          state: 'working',
          updatedAt: 1,
          lastAssistantMessage: 'Watering the beds.',
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a newer host can send a kind this build lacks.
          mainAgent: { state: 'working', stateStartedAt: 1, retrying: kind as 'server_error' }
        },
        state: 'working',
        presentation: {},
        now: 10_000,
        labels: { stopping: 'Stopping', monitoring: 'Monitoring', retrying: () => 'Retrying' }
      })
    expect(rowLine('server_error')).toBe('Retrying')
    expect(rowLine('quota_backoff')).toBe('Watering the beds.')
  })
})
