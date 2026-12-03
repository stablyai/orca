import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceCleanupCandidate } from '../../../../../../shared/workspace-cleanup/workspace-cleanup'
import type { WorkspaceCleanupRemoveResult } from '@/store/slices/workspace-cleanup/workspace-cleanup-removal'
import { getWorkspaceCleanupCandidateIdentity } from '../../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import { makeFacetCandidate as makeCandidate } from '../../query/workspace-cleanup-facet.test.fixture'
import {
  isStrictWorkspaceCleanupDescendant,
  WorkspaceCleanupBlockerIndex
} from './workspace-cleanup-ancestor-skips'
import { startWorkspaceCleanupBackgroundRemoval } from './workspace-cleanup-background-removal'

vi.mock('sonner', () => ({ toast: { info: vi.fn(), error: vi.fn(), warning: vi.fn() } }))

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function buildRandomizedCandidates(seed: number): WorkspaceCleanupCandidate[] {
  const rand = createMulberry32(seed)
  const hosts: Partial<Pick<WorkspaceCleanupCandidate, 'executionHostId' | 'connectionId'>>[] = [
    { executionHostId: 'local' },
    { executionHostId: 'ssh:alpha' },
    { connectionId: 'alpha' },
    { executionHostId: 'ssh:beta' }
  ]
  const roots = [
    '/',
    '/repo',
    '/Users/caf\u00e9',
    '/Users/cafe\u0301',
    '/tmp/dir\\with-slash',
    'C:\\',
    'C:\\Work',
    'c:/work',
    '\\\\Server\\Share',
    '\\\\SERVER\\share',
    '\\\\wsl.localhost\\Ubuntu\\home\\dev',
    '\\\\wsl$\\UBUNTU\\home\\dev'
  ]
  const segments = ['a', 'A', 'b', 'c', 'wt-1', 'wt-10', 'nested', 'caf\u00e9', 'cafe\u0301']
  const candidates: WorkspaceCleanupCandidate[] = []

  for (let i = 0; i < 80; i += 1) {
    const host = hosts[Math.floor(rand() * hosts.length)]
    const root = roots[Math.floor(rand() * roots.length)]
    const depth = Math.floor(rand() * 4)
    const isWin = root.includes('\\') || /^[a-z]:/i.test(root)
    const sep = isWin && rand() < 0.6 ? '\\' : '/'
    let path = root
    for (let d = 0; d < depth; d += 1) {
      const seg = segments[Math.floor(rand() * segments.length)]
      path = path.endsWith('/') || path.endsWith('\\') ? `${path}${seg}` : `${path}${sep}${seg}`
    }
    if (rand() < 0.2 && !path.endsWith('/') && !path.endsWith('\\')) {
      path += sep
    }
    candidates.push(
      makeCandidate({
        ...host,
        worktreeId: `wt-${i}`,
        displayName: `wt-${i}`,
        path
      })
    )
  }
  return candidates
}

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

  it('matches the legacy descendant filter across randomized nested paths and multiple hosts', () => {
    const rand = createMulberry32(21370)
    const candidates = buildRandomizedCandidates(21370)
    const index = new WorkspaceCleanupBlockerIndex()
    const activeBlockers: WorkspaceCleanupCandidate[] = []

    for (let step = 0; step < 160; step += 1) {
      const candidate = candidates[Math.floor(rand() * candidates.length)]
      const existingAt = activeBlockers.indexOf(candidate)
      if (existingAt === -1) {
        activeBlockers.push(candidate)
        index.add(candidate)
      } else {
        activeBlockers.splice(existingAt, 1)
        index.remove(candidate)
      }

      for (const query of candidates) {
        const expected = activeBlockers.filter((failed) =>
          isStrictWorkspaceCleanupDescendant(query, failed)
        )
        const actual = index.findBlockingDescendants(query)
        expect(actual).toEqual(expected)
      }
    }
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

  it('unblocks and retries provisionally blocked ancestors when the timed-out child succeeds post-batch', async () => {
    const outer = makeCandidate({ executionHostId: 'local', worktreeId: 'wt-a', path: '/a' })
    const middle = makeCandidate({ executionHostId: 'local', worktreeId: 'wt-ab', path: '/a/b' })
    const inner = makeCandidate({ executionHostId: 'local', worktreeId: 'wt-abc', path: '/a/b/c' })

    const innerDeferred = Promise.withResolvers<WorkspaceCleanupRemoveResult>()
    const attempted: string[] = []
    let batchResult: WorkspaceCleanupRemoveResult | null = null
    const lateResults: WorkspaceCleanupRemoveResult[] = []

    startWorkspaceCleanupBackgroundRemoval({
      candidates: [outer, middle, inner],
      removalTimeoutMs: 100,
      removalSettlementGraceMs: 20,
      removeCandidates: ([worktreeId]) => {
        attempted.push(worktreeId)
        if (worktreeId === inner.worktreeId) {
          return innerDeferred.promise
        }
        const candidate = worktreeId === middle.worktreeId ? middle : outer
        return Promise.resolve({
          removedIds: [candidate.worktreeId],
          removedIdentities: [getWorkspaceCleanupCandidateIdentity(candidate)],
          failures: []
        })
      },
      onProgress: () => {},
      onResult: (result) => {
        batchResult = result
      },
      onLateResult: (result) => {
        lateResults.push(result)
      }
    })

    await vi.advanceTimersByTimeAsync(150)
    expect(batchResult).not.toBeNull()
    expect(batchResult!.failures.map((f) => [f.worktreeId, f.provisional])).toEqual([
      [inner.worktreeId, true],
      [middle.worktreeId, true],
      [outer.worktreeId, true]
    ])

    innerDeferred.resolve({
      removedIds: [inner.worktreeId],
      removedIdentities: [getWorkspaceCleanupCandidateIdentity(inner)],
      failures: []
    })
    await vi.advanceTimersByTimeAsync(0)

    expect(attempted).toEqual([inner.worktreeId, middle.worktreeId, outer.worktreeId])
    expect(lateResults.flatMap((r) => r.removedIds)).toEqual([
      inner.worktreeId,
      middle.worktreeId,
      outer.worktreeId
    ])
    expect(lateResults.flatMap((r) => r.failures)).toEqual([])
  })
})
