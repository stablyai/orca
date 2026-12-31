import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceCleanupCandidate } from '#shared/workspace-cleanup/workspace-cleanup'
import type { WorkspaceCleanupRemoveResult } from '@/store/slices/workspace-cleanup/workspace-cleanup-removal'
import { getWorkspaceCleanupCandidateIdentity } from '#shared/workspace-cleanup/workspace-cleanup-host-identity'
import { makeFacetCandidate as makeCandidate } from '../../query/workspace-cleanup-facet.test.fixture'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { WorkspaceCleanupBlockerIndex } from './workspace-cleanup-ancestor-skips'
import { startWorkspaceCleanupBackgroundRemoval } from './workspace-cleanup-background-removal'

vi.mock('sonner', () => ({ toast: { info: vi.fn(), error: vi.fn(), warning: vi.fn() } }))

describe('WorkspaceCleanupBlockerIndex', () => {
  it('matches hardcoded cross-platform, Unicode, UNC, WSL, and host-isolated expectations', () => {
    const index = new WorkspaceCleanupBlockerIndex()
    const posixChild = makeCandidate({
      executionHostId: 'local',
      worktreeId: 'posix-child',
      path: '/Users/caf\u00e9/repo/wt'
    })
    const sshSiblingHost = makeCandidate({
      executionHostId: 'ssh:alpha',
      worktreeId: 'ssh-child',
      path: '/Users/caf\u00e9/repo/wt'
    })
    const winChild = makeCandidate({
      executionHostId: 'local',
      worktreeId: 'win-child',
      path: 'C:\\Work\\Repo\\wt'
    })
    const uncChild = makeCandidate({
      executionHostId: 'local',
      worktreeId: 'unc-child',
      path: '\\\\SERVER\\Share\\dir\\wt'
    })
    const wslChild = makeCandidate({
      executionHostId: 'local',
      worktreeId: 'wsl-child',
      path: '\\\\wsl$\\UBUNTU\\home\\dev\\wt'
    })

    for (const child of [posixChild, sshSiblingHost, winChild, uncChild, wslChild]) {
      index.add(child)
    }

    const idsFor = (candidate: WorkspaceCleanupCandidate): string[] =>
      index.findBlockingDescendants(candidate).map((c) => c.worktreeId)

    // NFD parent matches NFC child on same host, never cross-host.
    expect(
      idsFor(
        makeCandidate({
          executionHostId: 'local',
          worktreeId: 'q1',
          path: '/Users/cafe\u0301/repo/'
        })
      )
    ).toEqual(['posix-child'])
    // Legacy connectionId matches explicit ssh:<id>.
    expect(
      idsFor(
        makeCandidate({
          connectionId: 'alpha',
          worktreeId: 'q2',
          path: '/Users/caf\u00e9'
        })
      )
    ).toEqual(['ssh-child'])
    // Windows drive root and case-insensitive subpath.
    expect(
      idsFor(makeCandidate({ executionHostId: 'local', worktreeId: 'q3', path: 'c:\\' }))
    ).toEqual(['win-child'])
    expect(
      idsFor(makeCandidate({ executionHostId: 'local', worktreeId: 'q4', path: 'c:/work' }))
    ).toEqual(['win-child'])
    // Windows UNC case-insensitive match.
    expect(
      idsFor(
        makeCandidate({
          executionHostId: 'local',
          worktreeId: 'q5',
          path: '\\\\server\\share\\DIR'
        })
      )
    ).toEqual(['unc-child'])
    // WSL UNC alias folds distro/server case but keeps Linux tail case-sensitive.
    expect(
      idsFor(
        makeCandidate({
          executionHostId: 'local',
          worktreeId: 'q6',
          path: '\\\\wsl.localhost\\Ubuntu\\home\\dev'
        })
      )
    ).toEqual(['wsl-child'])
    expect(
      idsFor(
        makeCandidate({
          executionHostId: 'local',
          worktreeId: 'q7',
          path: '\\\\wsl.localhost\\Ubuntu\\home\\DEV'
        })
      )
    ).toEqual([])
    // Equal path is not a strict descendant.
    expect(idsFor(posixChild)).toEqual([])
  })
})

describe('startWorkspaceCleanupBackgroundRemoval provisional ancestor settlement', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('unblocks and retries a chain of provisionally blocked ancestors when the timed-out child succeeds in-batch', async () => {
    // Queue sorts by descending path length: /aa/bb/cc -> /aa/bb -> /aa -> /z, so both ancestors skip before /z starts.
    const outer = makeCandidate({ executionHostId: 'local', worktreeId: 'wt-a', path: '/aa' })
    const middle = makeCandidate({ executionHostId: 'local', worktreeId: 'wt-ab', path: '/aa/bb' })
    const inner = makeCandidate({
      executionHostId: 'local',
      worktreeId: 'wt-abc',
      path: '/aa/bb/cc'
    })
    const other = makeCandidate({
      executionHostId: 'local',
      worktreeId: 'wt-other',
      path: '/z'
    })

    const innerDeferred = Promise.withResolvers<WorkspaceCleanupRemoveResult>()
    const otherDeferred = Promise.withResolvers<WorkspaceCleanupRemoveResult>()
    const attempted: string[] = []
    const rowFailures: [string, boolean | undefined][] = []
    let finalResult: WorkspaceCleanupRemoveResult | null = null

    startWorkspaceCleanupBackgroundRemoval({
      candidates: [outer, middle, inner, other],
      removalTimeoutMs: 100,
      removalSettlementGraceMs: 20,
      removeCandidates: ([worktreeId]) => {
        attempted.push(worktreeId)
        if (worktreeId === inner.worktreeId) {
          return innerDeferred.promise
        }
        if (worktreeId === other.worktreeId) {
          return otherDeferred.promise
        }
        const candidate = worktreeId === middle.worktreeId ? middle : outer
        return Promise.resolve({
          removedIds: [candidate.worktreeId],
          removedIdentities: [getWorkspaceCleanupCandidateIdentity(candidate)],
          failures: []
        })
      },
      onRowFailed: (failure) => {
        rowFailures.push([failure.worktreeId, failure.provisional])
      },
      onProgress: () => {},
      onResult: (result) => {
        finalResult = result
      }
    })

    // Timeout inner so middle and outer are provisionally skipped, then hold on /z.
    await vi.advanceTimersByTimeAsync(150)
    expect(attempted).toEqual([inner.worktreeId, other.worktreeId])
    expect(rowFailures).toEqual([
      [inner.worktreeId, true],
      [middle.worktreeId, true],
      [outer.worktreeId, true]
    ])

    // Late success of inner must unblock both middle and outer without stranding outer.
    innerDeferred.resolve({
      removedIds: [inner.worktreeId],
      removedIdentities: [getWorkspaceCleanupCandidateIdentity(inner)],
      failures: []
    })
    await vi.advanceTimersByTimeAsync(0)

    otherDeferred.resolve({
      removedIds: [other.worktreeId],
      removedIdentities: [getWorkspaceCleanupCandidateIdentity(other)],
      failures: []
    })
    await vi.advanceTimersByTimeAsync(0)

    expect(attempted).toEqual([
      inner.worktreeId,
      other.worktreeId,
      middle.worktreeId,
      outer.worktreeId
    ])
    expect(finalResult).not.toBeNull()
    expect(finalResult!.failures).toEqual([])
    expect(finalResult!.removedIds).toEqual([
      inner.worktreeId,
      other.worktreeId,
      middle.worktreeId,
      outer.worktreeId
    ])
  })

  it('asks again before discarding work in a parent whose child settles after the batch ended', async () => {
    const child = makeCandidate({
      executionHostId: 'local',
      repoId: 'repo1',
      worktreeId: 'repo1::/aa/bb',
      path: '/aa/bb'
    })
    const parent = makeCandidate({
      executionHostId: 'local',
      repoId: 'repo1',
      worktreeId: 'repo1::/aa',
      path: '/aa',
      blockers: ['dirty-files'],
      git: { clean: false, upstreamAhead: 0, upstreamBehind: 0, checkedAt: 1 }
    })
    // Newer edits scan identically to the approved ones: still just 'dirty-files'.
    vi.stubGlobal('window', {
      api: {
        workspaceCleanup: {
          scan: ({ worktreeIds }: { worktreeIds: string[] }) =>
            Promise.resolve({
              scannedAt: 1,
              candidates: [parent, child].filter((c) => worktreeIds.includes(c.worktreeId)),
              errors: []
            }),
          dismiss: () => Promise.resolve()
        }
      }
    })
    const childRemoval = Promise.withResolvers<{ ok: true }>()
    const removeWorktree = vi.fn((target: { id: string }) =>
      target.id === child.worktreeId ? childRemoval.promise : Promise.resolve({ ok: true as const })
    )
    const store = createTestStore()
    store.setState({ removeWorktree })
    const lateFailures: (string | undefined)[] = []

    startWorkspaceCleanupBackgroundRemoval({
      candidates: [parent, child],
      removalTimeoutMs: 100,
      removalSettlementGraceMs: 20,
      removeCandidates: (ids, options) =>
        store.getState().removeWorkspaceCleanupCandidates(ids, options),
      onProgress: () => {},
      onLateResult: (result) => {
        lateFailures.push(...result.failures.map((failure) => failure.reasonCode))
      }
    })
    // The store loads its removal module on first use.
    await vi.waitFor(() => expect(removeWorktree).toHaveBeenCalled())
    await vi.advanceTimersByTimeAsync(150)
    childRemoval.resolve({ ok: true })
    await vi.advanceTimersByTimeAsync(0)

    expect(removeWorktree.mock.calls.map(([target]) => target.id)).toEqual([child.worktreeId])
    expect(lateFailures).toEqual(['force-needs-approval'])
    vi.unstubAllGlobals()
  })
})
