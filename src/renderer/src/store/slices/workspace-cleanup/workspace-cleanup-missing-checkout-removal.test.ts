import { expect, it } from 'vitest'
import type { WorkspaceCleanupCandidate } from '../../../../../shared/workspace-cleanup/workspace-cleanup'
import { getWorkspaceCleanupCandidateIdentity } from '../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import { evaluateWorkspaceCleanupPreflight } from './workspace-cleanup-removal-targets'

const NOW = 1_700_000_000_000
const WORKTREE_ID = 'repo1::/workspaces/gone'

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

it('never turns approval for a missing registration into permission to remove checkout files', () => {
  const approved = candidate(true)
  const identity = getWorkspaceCleanupCandidateIdentity(approved)
  const target = {
    kind: 'target' as const,
    worktreeId: WORKTREE_ID,
    executionHostId: 'local' as const,
    displayName: approved.displayName,
    approvedCandidate: approved
  }
  const owners = new Map([[WORKTREE_ID, new Set([identity])]])
  for (const gitUnknown of [false, true]) {
    const fresh = candidate(false)
    if (gitUnknown) {
      fresh.git.clean = null
      fresh.git.checkedAt = null
      fresh.blockers = ['git-status-error']
    }
    const rows = new Map([[identity, fresh]])
    for (const consent of [undefined, { identity, attemptId: 'attempt' }]) {
      const result = evaluateWorkspaceCleanupPreflight(target, rows, owners, [], {
        unverifiedRemovalConsent: consent,
        getConsentAttemptId: () => 'attempt'
      })
      expect(result.ok).toBe(false)
      if (result.ok) {
        throw new Error('A restored checkout was admitted')
      }
      expect(result.failure.canDeleteAnyway).toBeUndefined()
    }
    if (gitUnknown) {
      const ordinary = { ...target, approvedCandidate: fresh }
      const result = evaluateWorkspaceCleanupPreflight(ordinary, rows, owners)
      expect(result.ok).toBe(false)
      if (result.ok) {
        throw new Error('An unverified ordinary checkout was admitted')
      }
      expect(result.failure.canDeleteAnyway).toBe(true)
      expect(
        evaluateWorkspaceCleanupPreflight(ordinary, rows, owners, [], {
          unverifiedRemovalConsent: { identity, attemptId: 'attempt' },
          getConsentAttemptId: () => 'attempt'
        }).ok
      ).toBe(true)
    }
  }
})
