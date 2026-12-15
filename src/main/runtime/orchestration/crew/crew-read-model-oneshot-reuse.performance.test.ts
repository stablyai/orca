import { afterEach, describe, expect, it, vi } from 'vitest'
import { CREW_HOST_GRACE_MS, CrewReadModel } from './crew-read-model'
import { fixture } from './crew-read-model.test-fixture'
import type { CrewInvalidation } from './crew-changes'
import type { FleetAgentStatusEvidence } from '../../../../shared/orchestration/fleet/orchestration-fleet-agent-status-evidence'

describe('CrewReadModel one-shot read host reuse', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('reuses one derived host across one-shot read bursts, admits invalidations, and releases after grace', () => {
    vi.useFakeTimers()
    const f = fixture()
    let dependencyReads = 0
    let wakeCallback: ((facets: CrewInvalidation) => void) | undefined
    let unwatchedCount = 0

    const model = new CrewReadModel(
      () => {
        dependencyReads += 1
        return f.deps
      },
      (wake) => {
        wakeCallback = wake
        return () => {
          unwatchedCount += 1
        }
      }
    )

    // Burst of one-shot reads across distinct parties reuses one derived host.
    model.read('term_a')
    model.read('term_b')
    model.read('term_c')
    expect(dependencyReads).toBe(1)
    expect(unwatchedCount).toBe(0)

    // A scoped topology invalidation during the grace window must not be dropped by empty relevance.
    const scopedTopology: CrewInvalidation = Object.assign(new Set(['topology'] as const), {
      parties: new Set(['term_d'])
    })
    wakeCallback?.(scopedTopology)
    model.read('term_d')
    expect(dependencyReads).toBe(2)

    // The first subscriber narrows wakes to its own rows: the unfiltered host, which cached other
    // parties' rows, rebuilds once and is then reused.
    const unsub = model.subscribe(() => undefined, 'term_d')
    model.read('term_d')
    expect(dependencyReads).toBe(3)
    model.read('term_d')
    expect(dependencyReads).toBe(3)
    unsub()

    // After the grace window elapses with no subscribers, the watch and host are released.
    vi.advanceTimersByTime(CREW_HOST_GRACE_MS + 1)
    expect(unwatchedCount).toBe(1)

    model.read('term_a')
    expect(dependencyReads).toBe(4)
  })

  it('clears orphaned partyRelevance when an unscoped listener leaves before one-shot reads', () => {
    vi.useFakeTimers()
    const f = fixture()
    let dependencyReads = 0
    let wakeCallback: ((facets: CrewInvalidation) => void) | undefined

    const model = new CrewReadModel(
      () => {
        dependencyReads += 1
        return f.deps
      },
      (wake) => {
        wakeCallback = wake
        return () => undefined
      }
    )

    const unsub = model.subscribe(() => undefined)
    model.read('term_a')
    expect(dependencyReads).toBe(1)
    unsub()

    // One-shot read for a different party must rebuild fresh and reset to unfiltered mode.
    model.read('term_b')
    expect(dependencyReads).toBe(2)

    // Subsequent scoped wake for another party must be admitted rather than dropped by old relevance.
    const scopedTopology: CrewInvalidation = Object.assign(new Set(['topology'] as const), {
      parties: new Set(['term_c'])
    })
    wakeCallback?.(scopedTopology)
    model.read('term_c')
    expect(dependencyReads).toBe(3)
  })

  it('never promotes a departed-party-filtered host into an unfiltered host without rebuilding', () => {
    vi.useFakeTimers()
    const f = fixture()
    let dependencyReads = 0
    let wakeCallback: ((facets: CrewInvalidation) => void) | undefined

    const model = new CrewReadModel(
      () => {
        dependencyReads += 1
        return f.deps
      },
      (wake) => {
        wakeCallback = wake
        return () => undefined
      }
    )

    const unsubA = model.subscribe(() => undefined, 'term_a')
    model.read('term_a')
    expect(dependencyReads).toBe(1)

    // A scoped topology wake for term_b while term_a is filtering is dropped (host is stale for term_b).
    const wakeForB: CrewInvalidation = Object.assign(new Set(['topology'] as const), {
      parties: new Set(['term_b'])
    })
    wakeCallback?.(wakeForB)
    unsubA()

    // Returning one-shot read for departed term_a reuses the term_a-filtered host safely.
    model.read('term_a')
    expect(dependencyReads).toBe(1)

    // Reading term_b afterwards MUST rebuild because the retained host was filtered for term_a.
    model.read('term_b')
    expect(dependencyReads).toBe(2)

    // Subscribing narrows the unfiltered host to term_b's rows: it rebuilds once, then is reused.
    const unsubB = model.subscribe(() => undefined, 'term_b')
    model.read('term_b')
    expect(dependencyReads).toBe(3)
    model.read('term_b')
    expect(dependencyReads).toBe(3)
    unsubB()
  })

  it('forces first-subscribe rebuild for another party after departed party did a one-shot read', () => {
    vi.useFakeTimers()
    const f = fixture()
    let dependencyReads = 0

    const model = new CrewReadModel(
      () => {
        dependencyReads += 1
        return f.deps
      },
      () => () => undefined
    )

    const unsubA = model.subscribe(() => undefined, 'term_a')
    model.read('term_a')
    unsubA()
    model.read('term_a')
    expect(dependencyReads).toBe(1)

    // Subscribing for term_b must NOT reuse the term_a-filtered host without rebuilding.
    const unsubB = model.subscribe(() => undefined, 'term_b')
    model.read('term_b')
    expect(dependencyReads).toBe(2)
    unsubB()
  })

  it('rebuilds on listener-free read when shown dispatches include a skipped stale dispatch', () => {
    vi.useFakeTimers()
    const f = fixture()
    const worker = f.assign('term_worker', 'term_peer', 'Stale dispatch')
    let dependencyReads = 0
    let wakeCallback: ((facets: CrewInvalidation) => void) | undefined

    const model = new CrewReadModel(
      () => {
        dependencyReads += 1
        return f.deps
      },
      (wake) => {
        wakeCallback = wake
        return () => undefined
      }
    )

    const unsubA = model.subscribe(() => undefined, 'term_outbound')
    model.read('term_outbound')
    expect(dependencyReads).toBe(1)

    // Dispatch write for worker not shown by term_outbound is recorded as stale rather than rebuilding immediately.
    const skippedWrite: CrewInvalidation = Object.assign(new Set(['topology'] as const), {
      dispatchIds: new Set([worker.id])
    })
    wakeCallback?.(skippedWrite)

    // A listener-free read for term_peer (beside live subscriber term_outbound) sees the stale dispatch and rebuilds.
    model.read('term_peer')
    expect(dependencyReads).toBe(2)
    unsubA()
  })

  it('applies scoped and unscoped assignments wakes on a retained one-shot host', () => {
    vi.useFakeTimers()
    const f = fixture()
    const started = f.db.createStartingWorkerDispatch({
      taskSpec: 'Stage task',
      taskTitle: 'Stage task',
      taskRunId: f.run.id,
      taskCreatedByTerminalHandle: 'term_coord',
      taskCreatedByPaneKey: f.handles.get('term_coord'),
      creator: { kind: 'terminal', handle: 'term_coord', paneKey: f.handles.get('term_coord') },
      maxDepth: 10,
      startOptions: { agent: 'claude' }
    })
    const dispatchId = started.dispatch.id
    let dependencyReads = 0
    let wakeCallback: ((facets: CrewInvalidation) => void) | undefined

    const model = new CrewReadModel(
      () => {
        dependencyReads += 1
        return f.deps
      },
      (wake) => {
        wakeCallback = wake
        return () => undefined
      }
    )

    // Initial one-shot read builds and retains an unfiltered host.
    const initial = model.read('term_coord')
    expect(dependencyReads).toBe(1)
    expect(initial.sections.managing.find((row) => row.role === 'worker')?.progress).toBeUndefined()

    // Stage-only assignment update patches the retained one-shot host in place without rebuilding.
    f.db.recordWorkerStage({ dispatchId, stage: 'creating_worktree' })
    const scopedAssignments: CrewInvalidation = Object.assign(new Set(['assignments'] as const), {
      dispatchIds: new Set([dispatchId])
    })
    wakeCallback?.(scopedAssignments)
    const patched = model.read('term_coord')
    expect(dependencyReads).toBe(1)
    expect(patched.sections.managing.find((row) => row.role === 'worker')?.progress).toBe(
      'creating worktree'
    )

    // Non-stage assignment mutation (markWorkerDispatchReady changes worker state) falls back to full rebuild.
    f.db.markWorkerDispatchReady(dispatchId)
    wakeCallback?.(scopedAssignments)
    const rebuilt = model.read('term_coord')
    expect(dependencyReads).toBe(2)
    expect(rebuilt.sections.managing.find((row) => row.role === 'worker')?.progress).toBe(
      'input accepted'
    )

    // Unscoped assignments wake promotes to a full rebuild even if another scoped patch was queued.
    wakeCallback?.(scopedAssignments)
    wakeCallback?.(new Set(['assignments'] as const))
    model.read('term_coord')
    expect(dependencyReads).toBe(3)
  })

  it('re-baselines watch scope when transitioning from departed-filtered to unfiltered one-shot mode', () => {
    vi.useFakeTimers()
    const f = fixture()
    let watchStarts = 0
    let watchDisposes = 0
    let lastWatchScopeWasNull = false
    let wakeCallback: ((facets: CrewInvalidation) => void) | undefined

    const model = new CrewReadModel(
      () => f.deps,
      (wake, relevance) => {
        watchStarts += 1
        wakeCallback = wake
        lastWatchScopeWasNull = relevance() === null
        return () => {
          watchDisposes += 1
        }
      }
    )

    const unsubA = model.subscribe(() => undefined, 'term_a')
    model.read('term_a')
    expect(watchStarts).toBe(1)
    expect(watchDisposes).toBe(0)
    unsubA()

    // Another party reading resets departed filtering and restarts the watch under null scope.
    model.read('term_b')
    expect(watchStarts).toBe(2)
    expect(watchDisposes).toBe(1)
    expect(lastWatchScopeWasNull).toBe(true)

    // Re-enter departed mode, then trigger a rebuild on the departed party's own one-shot read.
    const unsubA2 = model.subscribe(() => undefined, 'term_a')
    model.read('term_a')
    unsubA2()
    wakeCallback?.(new Set(['topology'] as const))
    model.read('term_a')
    expect(watchStarts).toBe(3)
    expect(watchDisposes).toBe(2)
    expect(lastWatchScopeWasNull).toBe(true)
  })

  it('reads full statuses rather than promoting partial statuses on listener-free status-identity rebuild', () => {
    vi.useFakeTimers()
    const f = fixture()
    f.assign('term_worker', 'term_coord', 'Status task')
    const workerPane = f.handles.get('term_worker')!
    const peerPane = f.handles.get('term_peer')!
    let fullStatusReads = 0
    let workerIncarnation = 'process:worker-1'
    let peerState: 'working' | 'done' = 'working'
    let wakeCallback: ((facets: CrewInvalidation) => void) | undefined

    const makeEvidence = (
      paneKey: string,
      terminalHandle: string,
      processIncarnation: string,
      state: 'working' | 'done'
    ): FleetAgentStatusEvidence => ({
      binding: { kind: 'pane', paneKey, terminalHandle, processIncarnation },
      clock: { kind: 'observed', at: Date.now() },
      deliveredAt: Date.now(),
      activity: {
        paneKey,
        connectionId: null,
        state,
        agentType: 'claude',
        model: null,
        worktreeId: null,
        restoredUnconfirmed: false,
        providerSessionOnly: false
      }
    })

    const makeDeps = () => {
      const fullStatuses = (): FleetAgentStatusEvidence[] => {
        fullStatusReads += 1
        return [
          makeEvidence(workerPane, 'term_worker', workerIncarnation, 'working'),
          makeEvidence(peerPane, 'term_peer', 'process:peer', peerState)
        ]
      }
      let cachedFull: FleetAgentStatusEvidence[] | undefined
      return {
        ...f.deps,
        get statuses() {
          return (cachedFull ??= fullStatuses())
        },
        set statuses(value) {
          cachedFull = value
        },
        statusesOfPanes: (panes: ReadonlySet<string>) =>
          panes.has(workerPane)
            ? [makeEvidence(workerPane, 'term_worker', workerIncarnation, 'working')]
            : []
      }
    }

    const model = new CrewReadModel(
      () => makeDeps(),
      (wake) => {
        wakeCallback = wake
        return () => undefined
      }
    )

    // Subscribe as term_coord (shows workerPane, does NOT show peerPane).
    const unsubCoord = model.subscribe(() => undefined, 'term_coord')
    const first = model.read('term_coord')
    expect(first.sections.managing.some((row) => row.role === 'worker')).toBe(true)
    expect(fullStatusReads).toBe(1)

    // Peer pane status changes (unshown -> skipped), and worker pane changes binding incarnation.
    peerState = 'done'
    wakeCallback?.(
      Object.assign(new Set(['status', 'names'] as const), {
        sessionIds: new Set(['session-peer'])
      })
    )
    workerIncarnation = 'process:worker-2'
    wakeCallback?.(
      Object.assign(new Set(['status', 'names'] as const), {
        paneKeys: new Set([workerPane])
      })
    )
    unsubCoord()

    // Departed one-shot read triggers status-identity rebuild; promoting to unfiltered MUST read full statuses.
    model.read('term_coord')
    expect(fullStatusReads).toBe(2)
  })

  it('rebuilds and re-baselines watch when orphaned relevance or unread departed party leaves', () => {
    vi.useFakeTimers()
    const f = fixture()
    let dependencyReads = 0
    let watchStarts = 0
    let lastWatchScopeWasNull = false
    let wakeCallback: ((facets: CrewInvalidation) => void) | undefined

    const model = new CrewReadModel(
      () => {
        dependencyReads += 1
        return f.deps
      },
      (wake, relevance) => {
        watchStarts += 1
        wakeCallback = wake
        lastWatchScopeWasNull = relevance() === null
        return () => undefined
      }
    )

    // Scenario A: partyA reads -> unscoped joins -> partyA leaves -> unscoped leaves -> orphaned relevance remains.
    const unsubA = model.subscribe(() => undefined, 'term_a')
    model.read('term_a')
    expect(dependencyReads).toBe(1)
    wakeCallback?.(Object.assign(new Set(['topology'] as const), { parties: new Set(['term_b']) }))
    const unsubU = model.subscribe(() => undefined)
    unsubA()
    unsubU()

    // One-shot read for term_b MUST detect orphaned relevance, rebuild, and restart watch under null scope.
    model.read('term_b')
    expect(dependencyReads).toBe(2)
    expect(watchStarts).toBe(2)
    expect(lastWatchScopeWasNull).toBe(true)

    // Scenario B: unscoped reads term_a -> term_b subscribes without reading -> both leave -> term_b reads.
    // The unscoped listener narrows the unfiltered host, so its read rebuilds.
    const unsubU2 = model.subscribe(() => undefined)
    model.read('term_a')
    expect(dependencyReads).toBe(3)
    const unsubB = model.subscribe(() => undefined, 'term_b')
    unsubU2()
    unsubB()

    // term_b was never in partyRelevance, so reading term_b MUST NOT treat it as covered by departed.
    model.read('term_b')
    expect(dependencyReads).toBe(4)
    expect(watchStarts).toBe(3)
    expect(lastWatchScopeWasNull).toBe(true)
  })

  it('re-baselines watch when subscribing a different party after a departed party leaves', () => {
    vi.useFakeTimers()
    const f = fixture()
    let watchStarts = 0
    let lastWatchScopeWasNull = false

    const model = new CrewReadModel(
      () => f.deps,
      (_wake, relevance) => {
        watchStarts += 1
        lastWatchScopeWasNull = relevance() === null
        return () => undefined
      }
    )

    const unsubA = model.subscribe(() => undefined, 'term_a')
    model.read('term_a')
    expect(watchStarts).toBe(1)
    unsubA()

    // Subscribing partyB clears partyA's scope and immediately re-baselines the watch under null scope.
    const unsubB = model.subscribe(() => undefined, 'term_b')
    expect(watchStarts).toBe(2)
    expect(lastWatchScopeWasNull).toBe(true)
    // A one-shot read for partyC before partyB reads rebuilds cleanly without losing watch sync.
    model.read('term_c')
    expect(watchStarts).toBe(2)
    unsubB()
  })

  it('propagates fresh openRuntimeIdentityRead across non-rebuild status/names refresh after skipped identity', () => {
    vi.useFakeTimers()
    const f = fixture()
    type RuntimeReader = NonNullable<typeof f.deps.openRuntimeIdentityRead>
    const createdReaders: RuntimeReader[] = []
    const seenRuntimeReaders: (RuntimeReader | undefined)[] = []
    let wakeCallback: ((facets: CrewInvalidation) => void) | undefined

    const model = new CrewReadModel(
      (previous) => {
        let reader = previous?.openRuntimeIdentityRead
        if (!reader) {
          reader = () => {
            throw new Error('unexpected runtime identity invocation')
          }
          createdReaders.push(reader)
        }
        seenRuntimeReaders.push(previous?.openRuntimeIdentityRead)
        return {
          ...f.deps,
          openRuntimeIdentityRead: reader
        }
      },
      (wake) => {
        wakeCallback = wake
        return () => undefined
      }
    )

    const unsub = model.subscribe(() => undefined, 'term_coord')
    model.read('term_coord')
    expect(createdReaders).toHaveLength(1)

    // Unrelated identity notice sets identitySkipped = true (fingerprint for term_coord did not move).
    wakeCallback?.(new Set(['identity'] as const))
    // Names-only wake reads fresh deps (passing previous = undefined) and must retain the fresh openRuntimeIdentityRead.
    wakeCallback?.(new Set(['names'] as const))
    model.read('term_coord')
    expect(createdReaders).toHaveLength(2)

    // A subsequent names wake reuses previous.deps — its openRuntimeIdentityRead must be the generation-2 reader.
    wakeCallback?.(new Set(['names'] as const))
    model.read('term_coord')
    expect(createdReaders).toHaveLength(2)
    expect(seenRuntimeReaders.at(-1)).toBe(createdReaders[1])
    unsub()
  })

  it('re-reads fresh deps and full statuses on status-identity promotion when listeners exist with empty partyRelevance or departed host', () => {
    vi.useFakeTimers()
    const f = fixture()
    f.assign('term_worker', 'term_coord', 'Promotion task')
    const workerPane = f.handles.get('term_worker')!
    const peerPane = f.handles.get('term_peer')!
    let fullStatusReads = 0
    let workerIncarnation = 'process:worker-1'
    let wakeCallback: ((facets: CrewInvalidation) => void) | undefined
    type RuntimeReader = NonNullable<typeof f.deps.openRuntimeIdentityRead>
    const createdReaders: RuntimeReader[] = []
    const seenRuntimeReaders: (RuntimeReader | undefined)[] = []

    const makeEvidence = (
      paneKey: string,
      terminalHandle: string,
      processIncarnation: string
    ): FleetAgentStatusEvidence => ({
      binding: { kind: 'pane', paneKey, terminalHandle, processIncarnation },
      clock: { kind: 'observed', at: Date.now() },
      deliveredAt: Date.now(),
      activity: {
        paneKey,
        connectionId: null,
        state: 'working',
        agentType: 'claude',
        model: null,
        worktreeId: null,
        restoredUnconfirmed: false,
        providerSessionOnly: false
      }
    })

    const model = new CrewReadModel(
      (previous) => {
        let reader = previous?.openRuntimeIdentityRead
        if (!reader) {
          reader = () => {
            throw new Error('unexpected runtime identity invocation')
          }
          createdReaders.push(reader)
        }
        seenRuntimeReaders.push(previous?.openRuntimeIdentityRead)
        const fullStatuses = (): FleetAgentStatusEvidence[] => {
          fullStatusReads += 1
          return [
            makeEvidence(workerPane, 'term_worker', workerIncarnation),
            makeEvidence(peerPane, 'term_peer', 'process:peer')
          ]
        }
        let cachedFull: FleetAgentStatusEvidence[] | undefined
        return {
          ...f.deps,
          openRuntimeIdentityRead: reader,
          get statuses() {
            return (cachedFull ??= fullStatuses())
          },
          set statuses(value) {
            cachedFull = value
          },
          statusesOfPanes: (panes: ReadonlySet<string>) =>
            panes.has(workerPane)
              ? [makeEvidence(workerPane, 'term_worker', workerIncarnation)]
              : []
        }
      },
      (wake) => {
        wakeCallback = wake
        return () => undefined
      }
    )

    // Subscribe term_coord, read, then mount term_other and unmount term_coord -> listeners.size === 1, partyRelevance.size === 0.
    const unsubCoord = model.subscribe(() => undefined, 'term_coord')
    model.read('term_coord')
    expect(fullStatusReads).toBe(1)
    expect(createdReaders).toHaveLength(1)

    const unsubOther = model.subscribe(() => undefined, 'term_other')
    unsubCoord()

    // Unshown session status skipped + shown worker pane binding changed -> status-identity promotion to unfiltered.
    wakeCallback?.(
      Object.assign(new Set(['status', 'names'] as const), {
        sessionIds: new Set(['session-peer'])
      })
    )
    workerIncarnation = 'process:worker-2'
    wakeCallback?.(
      Object.assign(new Set(['status', 'names'] as const), {
        paneKeys: new Set([workerPane])
      })
    )

    model.read('term_peer')
    expect(fullStatusReads).toBe(2)
    expect(createdReaders).toHaveLength(2)

    // Subsequent names wake reuses the promoted host — its openRuntimeIdentityRead must be the fresh generation-2 reader.
    wakeCallback?.(new Set(['names'] as const))
    model.read('term_peer')
    expect(seenRuntimeReaders.at(-1)).toBe(createdReaders[1])
    unsubOther()
  })

  it('records subsequent topology wakes even while a broad traffic wake is already pending', () => {
    vi.useFakeTimers()
    const f = fixture()
    let dependencyReads = 0
    let wakeCallback: ((facets: CrewInvalidation) => void) | undefined

    const model = new CrewReadModel(
      () => {
        dependencyReads += 1
        return f.deps
      },
      (wake) => {
        wakeCallback = wake
        return () => undefined
      }
    )

    model.read('term_coord')
    expect(dependencyReads).toBe(1)

    // First a broad traffic wake sets broadTraffic = true; a follow-up topology wake before the next read MUST still be recorded.
    wakeCallback?.(new Set(['traffic'] as const))
    wakeCallback?.(new Set(['topology'] as const))

    model.read('term_coord')
    expect(dependencyReads).toBe(2)
  })
})
