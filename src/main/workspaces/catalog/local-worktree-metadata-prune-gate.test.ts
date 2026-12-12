import { describe, expect, it } from 'vitest'
import {
  getLocalWorktreeMetadataPruneInputsGeneration,
  invalidateLocalWorktreeMetadataPruneInputs,
  invalidateLocalWorktreeMetadataPruneInputsForOwners,
  isLocalWorktreeMetadataPruneDue,
  markLocalWorktreeMetadataPruneStarted
} from './local-worktree-metadata-prune-gate'

describe('local worktree metadata prune gate', () => {
  it('re-arms only the released repo, even when a claim captured earlier lands afterwards', () => {
    markLocalWorktreeMetadataPruneStarted('repo-a')
    markLocalWorktreeMetadataPruneStarted('repo-b')
    const capturedForA = getLocalWorktreeMetadataPruneInputsGeneration('repo-a')

    invalidateLocalWorktreeMetadataPruneInputsForOwners(
      ['repo-a::/work/a-feature', 'folder:not-a-worktree', null],
      'automation-run-finished'
    )
    markLocalWorktreeMetadataPruneStarted('repo-a', capturedForA)

    expect(isLocalWorktreeMetadataPruneDue('repo-a')).toBe(true)
    expect(isLocalWorktreeMetadataPruneDue('repo-b')).toBe(false)

    markLocalWorktreeMetadataPruneStarted('repo-a')
    invalidateLocalWorktreeMetadataPruneInputs('session-host-removed')
    expect(isLocalWorktreeMetadataPruneDue('repo-a')).toBe(true)
    expect(isLocalWorktreeMetadataPruneDue('repo-b')).toBe(true)
  })

  it('scopes missing-worktree-sessions-pruned, session-owner-removed, and worktree-metadata-removed to affected repos only', () => {
    for (const reason of [
      'missing-worktree-sessions-pruned',
      'session-owner-removed',
      'worktree-metadata-removed'
    ] as const) {
      markLocalWorktreeMetadataPruneStarted('repo-a')
      markLocalWorktreeMetadataPruneStarted('repo-b')

      invalidateLocalWorktreeMetadataPruneInputsForOwners(['repo-a::/work/a-feature'], reason)

      expect(isLocalWorktreeMetadataPruneDue('repo-a'), reason).toBe(true)
      expect(isLocalWorktreeMetadataPruneDue('repo-b'), reason).toBe(false)
    }
  })
})
