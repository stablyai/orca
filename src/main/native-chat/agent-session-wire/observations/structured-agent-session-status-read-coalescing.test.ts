import { describe, expect, it, vi } from 'vitest'
import type {
  JournalObserverRead,
  JournalObserverResult,
  JournalWorkAuthority
} from '../../agent-session-journal/journal-observer-read'
import type { SqlAgentSessionJournal } from '../../agent-session-journal/journal-sql-store'
import type {
  JournalSqlWorkRead,
  JournalSqlWorkResult
} from '../../agent-session-journal/journal-work-read'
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
  it('coalesces 20 rapid status publishes into serial observer reads with no pileup', async () => {
    const fake = createFakeJournal()
    const session: StatusFeedSession = {
      journal: fake.journal,
      params: {
        provider: 'claude',
        location: {
          executionHostId: 'local',
          wslDistro: null,
          workspaceId: 'ws-1',
          workspaceKind: 'git-worktree'
        }
      }
    }
    const sessions = new Map<string, StatusFeedSession>([['chat-1', session]])
    const observedSequences: number[] = []
    const stableObserver = (projection: { sequence: number }) => {
      observedSequences.push(projection.sequence)
    }

    const feed = new StructuredAgentSessionStatusFeed({
      sessions,
      getConversation: () => null,
      now: () => 10_000,
      logger: { warn: vi.fn(), error: vi.fn() }
    })

    // Start the first publish and wait until its observer read is genuinely in flight.
    const publishes: Promise<void>[] = []
    fake.setSequence(1)
    const initial = feed.publish('chat-1', fake.journal, undefined, stableObserver)
    if (initial) {
      publishes.push(initial)
    }
    await vi.waitFor(() => expect(fake.observerReadCount()).toBe(1))

    // Fire 19 rapid commits while the initial observer read is still blocked on SQLite.
    for (let seq = 2; seq <= 20; seq += 1) {
      fake.setSequence(seq)
      const p = feed.publish('chat-1', fake.journal, undefined, stableObserver)
      if (p) {
        publishes.push(p)
      }
    }

    expect(fake.observerReadCount()).toBe(1)
    expect(fake.maxConcurrentObserver()).toBe(1)

    // Resolve the stale first read (captured at sequence 1 while live cursor is 20).
    const first = fake.observerDeferreds[0]!
    first.deferred.resolve(makeObserverResult(first.snapshotSequence, first.input.authority))

    // Coalescing schedules exactly one refresh at sequence 20.
    await vi.waitFor(() => expect(fake.observerReadCount()).toBe(2))
    expect(fake.maxConcurrentObserver()).toBe(1)

    const second = fake.observerDeferreds[1]!
    second.deferred.resolve(makeObserverResult(second.snapshotSequence, second.input.authority))

    await Promise.all(publishes)
    expect(fake.observerReadCount()).toBe(2)
    expect(fake.maxConcurrentObserver()).toBe(1)
    expect(observedSequences).toEqual([20])
    expect(feed.readPublished('chat-1')?.status).toBe('idle')
  })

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

  it('re-reads when botSession flips at the same cursor and re-evaluates quietEnd on cache hits', async () => {
    const fake = createFakeJournal()
    const projections = new StructuredAgentSessionJournalProjections()
    const capture = () => ({ authority: makeAuthority(), contextId: null })
    fake.setSequence(1)

    const p1 = projections.readSql(fake.journal, capture, () => {}, undefined, {
      botSession: false,
      quietEnd: () => false
    })
    await vi.waitFor(() => expect(fake.observerReadCount()).toBe(1))
    const first = fake.observerDeferreds[0]!
    expect(first.input.botSession).toBeUndefined()
    const base = makeObserverResult(1, first.input.authority)
    first.deferred.resolve({
      ...base,
      state: {
        ...base.state,
        latestRequest: {
          kind: 'turn',
          id: 't1',
          turnState: 'completed',
          outcome: 'success',
          settledAt: 1
        },
        summary: { ...base.state.summary, lastAssistantMessage: 'NO_REPLY', turnOutcome: 'success' }
      }
    })
    const nonBot = await p1
    expect(nonBot?.state.quiet).toBeUndefined()

    let quietEnd = false
    const p2 = projections.readSql(fake.journal, capture, () => {}, undefined, {
      botSession: true,
      quietEnd: () => quietEnd
    })
    await vi.waitFor(() => expect(fake.observerReadCount()).toBe(2))
    const second = fake.observerDeferreds[1]!
    expect(second.input.botSession).toBe(true)
    const botBase = makeObserverResult(1, second.input.authority)
    second.deferred.resolve({
      ...botBase,
      state: {
        ...botBase.state,
        latestRequest: {
          kind: 'turn',
          id: 't1',
          turnState: 'completed',
          outcome: 'success',
          settledAt: 1
        },
        summary: { ...botBase.state.summary, turnOutcome: 'success' }
      }
    })
    const botNormal = await p2
    expect(botNormal?.state.quiet).toBeUndefined()

    quietEnd = true
    const botQuiet = await projections.readSql(fake.journal, capture, () => {}, undefined, {
      botSession: true,
      quietEnd: () => quietEnd
    })
    expect(fake.observerReadCount()).toBe(2)
    expect(botQuiet?.state.quiet).toBe(true)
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

  it('fails readWorkSql after 4 mismatched reads while recovering when handle advances', async () => {
    const fake = createFakeJournal()
    const projections = new StructuredAgentSessionJournalProjections()
    const capture = () => ({ authority: makeAuthority(), contextId: null })
    fake.setSequence(1)
    fake.journal.reads.work = vi.fn(async (input: JournalSqlWorkRead) =>
      makeWorkResult(2, input.authority)
    )

    await expect(projections.readWorkSql(fake.journal, capture)).rejects.toMatchObject({
      name: 'AgentSessionJournalError',
      code: 'journal_position_diverged'
    })
    expect(fake.journal.reads.work).toHaveBeenCalledTimes(4)

    const recovering = createFakeJournal()
    let calls = 0
    recovering.setSequence(1)
    recovering.journal.reads.work = vi.fn(async (input: JournalSqlWorkRead) => {
      calls += 1
      if (calls === 1) {
        recovering.setSequence(2)
      }
      return makeWorkResult(2, input.authority)
    })
    const result = await projections.readWorkSql(recovering.journal, capture)
    expect(result?.cursor.sequence).toBe(2)
    expect(recovering.journal.reads.work).toHaveBeenCalledTimes(2)
  })

  it('stops status publish retries after 4 diverged observer reads and logs status-read once', async () => {
    const fake = createFakeJournal()
    fake.setSequence(1)
    fake.journal.reads.observer = vi.fn(async (input: JournalObserverRead) =>
      makeObserverResult(2, input.authority)
    )
    const warnLog = vi.fn()
    const sessions = new Map<string, StatusFeedSession>([
      [
        'chat-diverged',
        {
          journal: fake.journal,
          params: {
            provider: 'claude',
            location: {
              executionHostId: 'local',
              wslDistro: null,
              workspaceId: 'ws-1',
              workspaceKind: 'git-worktree'
            }
          }
        }
      ]
    ])
    const feed = new StructuredAgentSessionStatusFeed({
      sessions,
      getConversation: () => null,
      now: () => 10_000,
      logger: { warn: warnLog, error: vi.fn() }
    })

    await feed.publish('chat-diverged', fake.journal)

    expect(fake.journal.reads.observer).toHaveBeenCalledTimes(4)
    expect(warnLog).toHaveBeenCalledTimes(1)
    expect(warnLog.mock.calls[0]?.[0]).toBe('reading chat status failed')
    expect(warnLog.mock.calls[0]?.[1]).toMatchObject({
      scope: 'status-read',
      sessionId: 'chat-diverged',
      error: expect.objectContaining({
        name: 'AgentSessionJournalError',
        code: 'journal_position_diverged'
      })
    })
  })

  it('resets readWorkSql and readSql mismatch budgets when live position advances between backoff attempts', async () => {
    const workFake = createFakeJournal()
    const projections = new StructuredAgentSessionJournalProjections()
    const capture = () => ({ authority: makeAuthority(), contextId: null })
    let workDbSequence = 2
    let workOpeningCalls = 0
    workFake.setSequence(1)
    workFake.journal.openingCursor = () => {
      workOpeningCalls += 1
      if (workOpeningCalls === 6) {
        queueMicrotask(() => {
          workFake.setSequence(2)
          workDbSequence = 3
        })
      }
      return { epoch: 'epoch-1', sequence: 0 }
    }
    workFake.journal.reads.work = vi.fn(async (input: JournalSqlWorkRead) =>
      makeWorkResult(workDbSequence, input.authority)
    )

    await expect(projections.readWorkSql(workFake.journal, capture)).rejects.toMatchObject({
      name: 'AgentSessionJournalError',
      code: 'journal_position_diverged'
    })
    expect(workFake.journal.reads.work).toHaveBeenCalledTimes(7)

    const statusFake = createFakeJournal()
    let statusDbSequence = 2
    let observerCalls = 0
    let scheduledAdvance = false
    statusFake.setSequence(1)
    statusFake.journal.openingCursor = () => {
      if (observerCalls === 3 && !scheduledAdvance) {
        scheduledAdvance = true
        queueMicrotask(() => {
          statusFake.setSequence(2)
          statusDbSequence = 3
        })
      }
      return { epoch: 'epoch-1', sequence: 0 }
    }
    statusFake.journal.reads.observer = vi.fn(async (input: JournalObserverRead) => {
      observerCalls += 1
      return makeObserverResult(statusDbSequence, input.authority)
    })
    const warnLog = vi.fn()
    const feed = new StructuredAgentSessionStatusFeed({
      sessions: new Map<string, StatusFeedSession>([
        [
          'chat-backoff-advance',
          {
            journal: statusFake.journal,
            params: {
              provider: 'claude',
              location: {
                executionHostId: 'local',
                wslDistro: null,
                workspaceId: 'ws-1',
                workspaceKind: 'git-worktree'
              }
            }
          }
        ]
      ]),
      getConversation: () => null,
      now: () => 10_000,
      logger: { warn: warnLog, error: vi.fn() }
    })

    await feed.publish('chat-backoff-advance', statusFake.journal)

    expect(statusFake.journal.reads.observer).toHaveBeenCalledTimes(7)
    expect(warnLog).toHaveBeenCalledTimes(1)
    expect(warnLog.mock.calls[0]?.[1]).toMatchObject({
      scope: 'status-read',
      sessionId: 'chat-backoff-advance',
      error: expect.objectContaining({
        name: 'AgentSessionJournalError',
        code: 'journal_position_diverged'
      })
    })
  })
})
