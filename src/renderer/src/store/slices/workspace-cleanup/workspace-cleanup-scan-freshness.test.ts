import { describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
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

const makeRepo = (overrides: Partial<Repo> = {}): Repo => ({
  id: 'repo-1',
  path: '/repo',
  displayName: 'repo',
  badgeColor: '#666',
  addedAt: T0,
  ...overrides
})

const makeWorktree = (overrides: Partial<Worktree> = {}): Worktree => ({
  id: 'repo-1::/repo/feat',
  repoId: 'repo-1',
  path: '/repo/feat',
  head: 'abc123',
  branch: 'feat',
  isBare: false,
  isMainWorktree: false,
  displayName: 'feat',
  comment: '',
  linkedIssue: null,
  linkedLinearIssue: null,
  linkedPR: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  createdAt: T0,
  lastActivityAt: T0,
  ...overrides
})

const makeFolder = (overrides: Partial<FolderWorkspace> = {}): FolderWorkspace => ({
  id: 'folder-1',
  projectGroupId: 'group-1',
  name: 'notes',
  folderPath: '/notes',
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  createdAt: T0,
  updatedAt: T0,
  lastActivityAt: T0,
  ...overrides
})

function makeFreshState(
  overrides: Partial<WorkspaceCleanupFreshnessState> = {}
): WorkspaceCleanupFreshnessState {
  const base: WorkspaceCleanupFreshnessState = {
    workspaceCleanupScan: { scannedAt: T0, candidates: [makeCandidate()], errors: [] },
    workspaceCleanupError: null,
    workspaceCleanupScanFleetSignature: null,
    repos: [makeRepo()],
    worktreesByRepo: { 'repo-1': [makeWorktree()] },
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

describe('workspace cleanup scan freshness & invalidation', () => {
  it('measures freshness from settle time, expires at the boundary, and rejects partial scans with errors', () => {
    const settledAt = T0 + 30_000
    const state = makeFreshState({ workspaceCleanupScanSettledAt: settledAt })
    // Scan started >2m ago, settled <2m ago -> still reusable.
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

    // Partial scans with repo errors must never be reused.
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

  it('invalidates on workspace/folder/repo/host changes while surviving periodic health polls', () => {
    const base = makeFreshState()
    const baseSig = base.workspaceCleanupScanFleetSignature!
    const invalidated = (patch: Partial<WorkspaceCleanupFreshnessState>) =>
      canReuseWorkspaceCleanupScan(
        { ...base, ...patch, workspaceCleanupScanFleetSignature: baseSig },
        T0 + 5_000
      )

    expect(
      invalidated({
        worktreesByRepo: {
          'repo-1': [makeWorktree(), makeWorktree({ id: 'repo-1::/repo/new', path: '/repo/new' })]
        }
      })
    ).toBe(false)
    expect(invalidated({ worktreesByRepo: { 'repo-1': [] } })).toBe(false)
    expect(invalidated({ folderWorkspaces: [makeFolder()] })).toBe(false)
    expect(
      invalidated({ repos: [makeRepo({ executionHostId: 'ssh:devbox', connectionId: 'devbox' })] })
    ).toBe(false)
    expect(
      invalidated({ sshConnectionStates: new Map([['devbox', { status: 'connected' }]]) })
    ).toBe(false)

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

  it('merges Git evidence strictly by host-qualified identity, rejects stale revisions, and skips non-queueable targets', () => {
    useAppStore.setState(useAppStore.getInitialState(), true)
    const localRow = makeCandidate({
      worktreeId: 'repo-1::/repo/feat',
      executionHostId: 'local',
      git: UNCHECKED_GIT
    })
    const remoteRow = makeCandidate({
      worktreeId: 'repo-1::/repo/feat',
      executionHostId: 'ssh:devbox',
      connectionId: 'devbox',
      git: UNCHECKED_GIT
    })
    useAppStore.setState({
      workspaceCleanupScan: { scannedAt: T0, candidates: [localRow, remoteRow], errors: [] },
      workspaceCleanupScanRevision: 3,
      workspaceCleanupLoading: false
    })

    const remoteEvidence = makeCandidate({
      worktreeId: 'repo-1::/repo/feat',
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
    const updated = useAppStore.getState().workspaceCleanupScan!.candidates
    expect(updated[0].git.checkedAt).toBeNull()
    expect(updated[0].blockers).toEqual([])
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
        resolvedIdentities: new Set(useAppStore.getState().workspaceCleanupGitAttempted?.identities)
      })
    ).toEqual([localRow.worktreeId])
  })

  it('refreshes local blockers on reused snapshots without dropping Git evidence', async () => {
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

    await useAppStore.getState().refreshWorkspaceCleanupLocalEvidence()
    const [nextA, nextB] = useAppStore.getState().workspaceCleanupScan!.candidates
    expect(nextA.blockers).toEqual(['dirty-files'])
    expect(nextA.git.checkedAt).toBe(T0)
    expect(nextB.blockers).toContain('active-workspace')
    expect(nextB.git.checkedAt).toBe(T0)
  })
})
