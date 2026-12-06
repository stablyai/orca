// A checkout deleted outside Orca leaves only its Git registration; cleanup must unregister it, never delete files.
import { afterEach, describe, expect, it, vi } from 'vitest'

const NOW = 1_700_000_000_000
const WORKTREE_ID = 'repo1::/workspaces/gone'

const mockApi = {
  worktrees: { remove: vi.fn().mockResolvedValue({}) },
  hooks: {
    check: vi.fn().mockResolvedValue({ hasHooks: false, hooks: null, mayNeedUpdate: false })
  },
  workspaceCleanup: {
    scan: vi.fn(),
    dismiss: vi.fn().mockResolvedValue(undefined),
    recordRemovalSnapshotPrune: vi.fn().mockResolvedValue(undefined)
  },
  pty: { kill: vi.fn().mockResolvedValue(undefined) },
  ephemeralVm: { listRuntimes: vi.fn().mockResolvedValue([]), cleanup: vi.fn() }
}

// @ts-expect-error -- minimal window.api stub for the store under test
globalThis.window = { api: mockApi }

import { createTestStore, seedStore } from '../../testing/app-store-test-fixture'
import type { WorkspaceCleanupCandidate } from '../../../../../shared/workspace-cleanup/workspace-cleanup'

function candidate(checkoutMissing: boolean): WorkspaceCleanupCandidate {
  return {
    worktreeId: WORKTREE_ID,
    repoId: 'repo1',
    repoName: 'Repo 1',
    connectionId: null,
    executionHostId: 'local',
    displayName: 'gone',
    branch: 'feature/gone',
    path: '/workspaces/gone',
    reasons: ['inactive'],
    blockers: [],
    lastActivityAt: NOW - 60 * 24 * 60 * 60 * 1000,
    localContext: {
      terminalTabCount: 0,
      cleanEditorTabCount: 0,
      browserTabCount: 0,
      diffCommentCount: 0,
      newestDiffCommentAt: null
    },
    git: checkoutMissing
      ? {
          checkoutMissing: true,
          clean: null,
          upstreamAhead: null,
          upstreamBehind: null,
          checkedAt: NOW
        }
      : { clean: true, upstreamAhead: 0, upstreamBehind: 0, checkedAt: NOW },
    fingerprint: 'fingerprint'
  }
}

// The renderer catalog hides prunable rows, so only the project row routes the removal.
function storeWithFreshScan(fresh: WorkspaceCleanupCandidate) {
  mockApi.workspaceCleanup.scan.mockResolvedValue({
    scannedAt: NOW,
    candidates: [fresh],
    errors: []
  })
  const store = createTestStore()
  seedStore(store, {
    repos: [{ id: 'repo1', path: '/repo1', displayName: 'Repo 1', badgeColor: '', addedAt: 0 }]
  })
  return store
}

afterEach(() => {
  vi.clearAllMocks()
})

describe('workspace cleanup of a missing checkout', () => {
  it('asks the host to remove only the registration, unforced', async () => {
    const store = storeWithFreshScan(candidate(true))

    const result = await store
      .getState()
      .removeWorkspaceCleanupCandidates([WORKTREE_ID], { approvedCandidates: [candidate(true)] })

    expect(result.failures).toEqual([])
    expect(result.removedIds).toEqual([WORKTREE_ID])
    expect(mockApi.worktrees.remove).toHaveBeenCalledWith(
      expect.objectContaining({ worktreeId: WORKTREE_ID, registrationOnly: true, force: false })
    )
  })

  it('needs the confirmation step', async () => {
    const store = storeWithFreshScan(candidate(true))

    const result = await store.getState().removeWorkspaceCleanupCandidates([WORKTREE_ID])

    expect(result.removedIds).toEqual([])
    expect(mockApi.worktrees.remove).not.toHaveBeenCalled()
  })

  it('refuses when the checkout came back after confirmation', async () => {
    const store = storeWithFreshScan(candidate(false))

    const result = await store
      .getState()
      .removeWorkspaceCleanupCandidates([WORKTREE_ID], { approvedCandidates: [candidate(true)] })

    expect(result.removedIds).toEqual([])
    expect(result.failures[0]?.message).toMatch(
      /could not confirm the checkout is still missing, so nothing was removed/
    )
    expect(mockApi.worktrees.remove).not.toHaveBeenCalled()
  })
})
