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
import type { AgentSessionConversationName } from '#shared/agent-session/agent-session-wire'
import { applyAgentSessionConversationNames } from '#shared/agent-session/conversation-naming/agent-session-conversation-names'
import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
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
})

describe('the first list of chat names', () => {
  // One message over 4 MiB is refused whole, which left a paired reader with no names and no status.
  it('fits a paired connection at any size, and no part undoes a rename or delete sent before it', async () => {
    const longName = '名'.repeat(200)
    const longError = '名'.repeat(1_024)
    const chats = new Map(
      Array.from({ length: 8_000 }, (_, index) => [
        `chat-${index}`,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: naming reads only these fields of a record.
        {
          sessionId: `chat-${index}`,
          conversationName: longName,
          location: { workspaceId: 'workspace-1' },
          provider: 'codex'
        } as unknown as AgentSessionConversationView
      ])
    )
    const feed = new StructuredAgentSessionStatusFeed({
      sessions: new Map(),
      getConversation: (sessionId) => chats.get(sessionId) ?? null,
      listConversations: () => [...chats.values()],
      namingFailure: () => ({ message: longError, failedAt: 1, forName: longName }),
      now: () => 10_000,
      logger: { warn: vi.fn(), error: vi.fn() }
    })
    const room = Promise.withResolvers<void>()
    const messageBytes: number[] = []
    const names = new Map<string, AgentSessionConversationName>()
    feed.subscribe({
      id: 'paired-reader',
      waitForRoom: () => room.promise,
      emit: (event) => {
        messageBytes.push(Buffer.byteLength(JSON.stringify(event)))
        applyAgentSessionConversationNames(names, event)
      }
    })

    chats.set('chat-7999', { ...chats.get('chat-7999')!, conversationName: 'Renamed' })
    feed.publishConversationName('chat-7999')
    chats.delete('chat-7998')
    feed.remove([{ sessionId: 'chat-7998', agent: 'codex' }])
    room.resolve()

    await vi.waitFor(() => expect(names.size).toBe(7_999))
    expect(Math.max(...messageBytes)).toBeLessThan(4 * 1024 * 1024)
    expect(names.get('chat-7999')?.conversationName).toBe('Renamed')
    expect(names.has('chat-7998')).toBe(false)
  })
})
