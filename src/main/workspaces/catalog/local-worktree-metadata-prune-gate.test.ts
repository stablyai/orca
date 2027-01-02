import { describe, expect, it } from 'vitest'
import {
  getLocalWorktreeMetadataPruneInputsGeneration,
  invalidateLocalWorktreeMetadataPruneInputs,
  invalidateLocalWorktreeMetadataPruneInputsForOwners,
  isLocalWorktreeMetadataPruneDue,
  markLocalWorktreeMetadataPruneStarted,
  recordLocalWorktreeListingForPruneGate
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

  it('updates the listing fingerprint without re-arming when the scan already carried a due witness', () => {
    const repoId = 'repo-listing-fingerprint'
    markLocalWorktreeMetadataPruneStarted(repoId)
    expect(recordLocalWorktreeListingForPruneGate(repoId, ['/work/main'])).toBe(false)
    expect(isLocalWorktreeMetadataPruneDue(repoId)).toBe(false)

    // Flight already captured a due witness: record the new fingerprint and report change without re-arming.
    expect(
      recordLocalWorktreeListingForPruneGate(repoId, ['/work/main', '/work/feat-1'], {
        rearmPrune: false
      })
    ).toBe(true)
    expect(isLocalWorktreeMetadataPruneDue(repoId)).toBe(false)

    // Same paths again: fingerprint was stored, so no change is reported.
    expect(recordLocalWorktreeListingForPruneGate(repoId, ['/work/main', '/work/feat-1'])).toBe(
      false
    )

    // Silent listing change without a due witness (missed watcher event): must re-arm hygiene.
    expect(recordLocalWorktreeListingForPruneGate(repoId, ['/work/main'])).toBe(true)
    expect(isLocalWorktreeMetadataPruneDue(repoId)).toBe(true)
  })
})
