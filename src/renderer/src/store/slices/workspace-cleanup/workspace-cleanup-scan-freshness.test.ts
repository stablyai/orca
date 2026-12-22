import { describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { getWorkspaceCleanupCandidateIdentity } from '../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import { makeFacetCandidate as makeCandidate } from '@/components/workspace-cleanup/query/workspace-cleanup-facet.test.fixture'
import { selectWorkspaceCleanupGitEvidenceTargets } from '@/components/workspace-cleanup/candidate-evidence/workspace-cleanup-git-evidence'
import {
  canReuseWorkspaceCleanupScan,
  getWorkspaceCleanupFleetSignature,
  WORKSPACE_CLEANUP_SCAN_FRESHNESS_MS,
  type WorkspaceCleanupFreshnessState
} from './workspace-cleanup-scan-freshness'

const T0 = 1_700_000_000_000
const UNCHECKED_GIT = { clean: null, upstreamAhead: null, upstreamBehind: null, checkedAt: null }
const WT = {
  id: 'repo-1::/repo/feat',
  path: '/repo/feat',
  isPinned: false,
  branch: 'feat',
  head: 'abc'
}
const REPO = { id: 'repo-1', path: '/repo' }
const runtimeStatus = (
  sequence: number,
  checkedAt: number,
  verification: 'verified' | 'unavailable',
  transport: 'ready' | 'disconnected'
) => ({
  checkedAt,
  status: null,
  connectionGeneration: 1,
  snapshot: {
    environmentId: 'env-1',
    pairingRevision: 1,
    sequence,
    checkedAt,
    status: null,
    verification,
    transport
  }
})

function makeFreshState(
  overrides: Partial<WorkspaceCleanupFreshnessState> = {}
): WorkspaceCleanupFreshnessState {
  const base: WorkspaceCleanupFreshnessState = {
    workspaceCleanupScan: { scannedAt: T0, candidates: [makeCandidate()], errors: [] },
    workspaceCleanupError: null,
    workspaceCleanupScanFleetSignature: null,
    repos: [REPO],
    worktreesByRepo: { 'repo-1': [WT] },
    detectedWorktreesByRepo: {},
    folderWorkspaces: [],
    runtimeEnvironments: [],
    runtimeStatusByEnvironmentId: new Map(),
    sshConnectionStates: new Map(),
    ...overrides
  }
  return {
    ...base,
    workspaceCleanupScanFleetSignature:
      overrides.workspaceCleanupScanFleetSignature !== undefined
        ? overrides.workspaceCleanupScanFleetSignature
        : getWorkspaceCleanupFleetSignature(base)
  }
}

describe('workspace cleanup scan freshness & invalidation', () => {
  it('measures freshness from settle time, expires at the boundary, and rejects partial scans with errors', () => {
    const settledAt = T0 + 30_000
    const state = makeFreshState({ workspaceCleanupScanSettledAt: settledAt })
    expect(
      canReuseWorkspaceCleanupScan(state, T0 + WORKSPACE_CLEANUP_SCAN_FRESHNESS_MS + 10_000)
    ).toBe(true)
    expect(
      canReuseWorkspaceCleanupScan(state, settledAt + WORKSPACE_CLEANUP_SCAN_FRESHNESS_MS - 1)
    ).toBe(true)
    expect(
      canReuseWorkspaceCleanupScan(state, settledAt + WORKSPACE_CLEANUP_SCAN_FRESHNESS_MS)
    ).toBe(false)
    expect(canReuseWorkspaceCleanupScan(state, settledAt - 1)).toBe(false)

    const partial = makeFreshState({
      workspaceCleanupScan: {
        scannedAt: T0,
        candidates: [makeCandidate()],
        errors: [{ repoId: 'repo-1', repoName: 'repo', message: 'git failed' }]
      },
      workspaceCleanupScanSettledAt: settledAt
    })
    expect(canReuseWorkspaceCleanupScan(partial, settledAt + 1_000)).toBe(false)
  })

  it.each(['visible', 'detected'])(
    'invalidates when the %s catalog gains or loses a Git lock',
    (source) => {
      const catalog = (row: typeof WT & { locked?: boolean }) =>
        source === 'visible'
          ? { worktreesByRepo: { [REPO.id]: [row] } }
          : { worktreesByRepo: {}, detectedWorktreesByRepo: { [REPO.id]: { worktrees: [row] } } }
      const unlocked = catalog(WT)
      const locked = catalog({ ...WT, locked: true })
      const reuse = (before: typeof unlocked, after: typeof unlocked) =>
        canReuseWorkspaceCleanupScan({ ...makeFreshState(before), ...after }, T0 + 70_000)

      expect(reuse(unlocked, catalog({ ...WT, locked: false }))).toBe(true)
      expect([reuse(unlocked, locked), reuse(locked, unlocked)]).toEqual([false, false])
    }
  )

  it('invalidates when a workspace is renamed without a branch change', () => {
    const before = { worktreesByRepo: { [REPO.id]: [{ ...WT, displayName: 'Checkout' }] } }
    const after = { worktreesByRepo: { [REPO.id]: [{ ...WT, displayName: 'Invoice retry' }] } }

    expect(canReuseWorkspaceCleanupScan({ ...makeFreshState(before), ...after }, T0 + 70_000)).toBe(
      false
    )
  })

  it('invalidates on workspace/pin/folder/repo/host changes while surviving periodic health polls', () => {
    const base = makeFreshState()
    const baseSig = base.workspaceCleanupScanFleetSignature!
    const reuse = (patch: Partial<WorkspaceCleanupFreshnessState>) =>
      canReuseWorkspaceCleanupScan(
        { ...base, ...patch, workspaceCleanupScanFleetSignature: baseSig },
        T0 + 5_000
      )

    expect(
      reuse({ worktreesByRepo: { 'repo-1': [WT, { id: 'repo-1::/repo/new', path: '/repo/new' }] } })
    ).toBe(false)
    expect(reuse({ worktreesByRepo: { 'repo-1': [] } })).toBe(false)
    expect(reuse({ worktreesByRepo: { 'repo-1': [{ ...WT, isPinned: true }] } })).toBe(false)
    expect(reuse({ worktreesByRepo: { 'repo-1': [{ ...WT, branch: 'other' }] } })).toBe(false)
    expect(reuse({ worktreesByRepo: { 'repo-1': [{ ...WT, head: 'def' }] } })).toBe(false)
    expect(reuse({ folderWorkspaces: [{ id: 'folder-1', folderPath: '/notes' }] })).toBe(false)
    expect(
      reuse({ repos: [{ ...REPO, executionHostId: 'ssh:devbox', connectionId: 'devbox' }] })
    ).toBe(false)
    expect(reuse({ sshConnectionStates: new Map([['devbox', { status: 'connected' }]]) })).toBe(
      false
    )

    const runtimeBase = makeFreshState({
      runtimeEnvironments: [{ id: 'env-1', pairingRevision: 1 }],
      runtimeStatusByEnvironmentId: new Map([['env-1', runtimeStatus(1, T0, 'verified', 'ready')]])
    })
    expect(
      canReuseWorkspaceCleanupScan(
        {
          ...runtimeBase,
          runtimeStatusByEnvironmentId: new Map([
            ['env-1', runtimeStatus(2, T0 + 10_000, 'verified', 'ready')]
          ])
        },
        T0 + 10_000
      )
    ).toBe(true)
    expect(
      canReuseWorkspaceCleanupScan(
        {
          ...runtimeBase,
          runtimeStatusByEnvironmentId: new Map([
            ['env-1', runtimeStatus(3, T0 + 10_000, 'unavailable', 'disconnected')]
          ])
        },
        T0 + 10_000
      )
    ).toBe(false)
  })

  it('merges Git evidence strictly by host-qualified identity, preserves settledAt, and skips non-queueable targets', () => {
    useAppStore.setState(useAppStore.getInitialState(), true)
    const localRow = makeCandidate({
      worktreeId: WT.id,
      executionHostId: 'local',
      git: UNCHECKED_GIT
    })
    const remoteRow = makeCandidate({
      worktreeId: WT.id,
      executionHostId: 'ssh:devbox',
      connectionId: 'devbox',
      git: UNCHECKED_GIT
    })
    useAppStore.setState({
      workspaceCleanupScan: { scannedAt: T0, candidates: [localRow, remoteRow], errors: [] },
      workspaceCleanupScanRevision: 3,
      workspaceCleanupScanSettledAt: T0 + 1_000,
      workspaceCleanupLoading: false
    })

    const remoteEvidence = makeCandidate({
      worktreeId: WT.id,
      executionHostId: 'ssh:devbox',
      connectionId: 'devbox',
      blockers: ['dirty-files'],
      git: { clean: false, upstreamAhead: 1, upstreamBehind: 0, checkedAt: T0 + 500 }
    })
    useAppStore.getState().mergeWorkspaceCleanupGitEvidence({
      revision: 2,
      scannedAt: T0,
      candidates: [remoteEvidence]
    })
    expect(useAppStore.getState().workspaceCleanupScan?.candidates[1].git.checkedAt).toBeNull()

    useAppStore.getState().mergeWorkspaceCleanupGitEvidence({
      revision: 3,
      scannedAt: T0,
      candidates: [remoteEvidence],
      attemptedIdentities: [getWorkspaceCleanupCandidateIdentity(remoteRow)]
    })
    const state = useAppStore.getState()
    expect(state.workspaceCleanupScanSettledAt).toBe(T0 + 1_000)
    const updated = state.workspaceCleanupScan!.candidates
    expect(updated[0].git.checkedAt).toBeNull()
    expect(updated[1].git.checkedAt).toBe(T0 + 500)
    expect(updated[1].blockers).toEqual(['dirty-files'])

    const skipped = [
      makeCandidate({
        worktreeId: 'repo-1::/main',
        blockers: ['main-worktree'],
        git: UNCHECKED_GIT
      }),
      makeCandidate({
        worktreeId: 'repo-1::/folder',
        blockers: ['folder-repo'],
        git: UNCHECKED_GIT
      }),
      makeCandidate({
        worktreeId: 'repo-1::/ssh',
        blockers: ['ssh-disconnected'],
        git: UNCHECKED_GIT
      })
    ]
    expect(
      selectWorkspaceCleanupGitEvidenceTargets([...skipped, ...updated], {
        resolvedIdentities: new Set(state.workspaceCleanupGitAttempted?.identities)
      })
    ).toEqual([localRow.worktreeId])
  })

  it('refreshes local blockers without dropping Git evidence or resurrecting removed rows', async () => {
    useAppStore.setState(useAppStore.getInitialState(), true)
    const rowA = makeCandidate({
      worktreeId: 'repo-1::/repo/a',
      executionHostId: 'local',
      blockers: ['active-workspace', 'dirty-files'],
      git: { clean: false, upstreamAhead: 0, upstreamBehind: 0, checkedAt: T0 }
    })
    const rowB = makeCandidate({
      worktreeId: 'repo-1::/repo/b',
      executionHostId: 'local',
      blockers: [],
      git: { clean: true, upstreamAhead: 0, upstreamBehind: 0, checkedAt: T0 }
    })
    useAppStore.setState({
      activeWorktreeId: rowB.worktreeId,
      workspaceCleanupScan: { scannedAt: T0, candidates: [rowA, rowB], errors: [] },
      workspaceCleanupScanRevision: 4,
      workspaceCleanupLoading: false
    })

    const pending = useAppStore.getState().refreshWorkspaceCleanupLocalEvidence()
    useAppStore.setState({
      workspaceCleanupScan: { scannedAt: T0, candidates: [rowB], errors: [] }
    })
    await pending
    const remaining = useAppStore.getState().workspaceCleanupScan!.candidates
    expect(remaining).toHaveLength(1)
    expect(remaining[0].worktreeId).toBe(rowB.worktreeId)
    expect(remaining[0].blockers).toContain('active-workspace')
    expect(remaining[0].git.checkedAt).toBe(T0)
  })
})
