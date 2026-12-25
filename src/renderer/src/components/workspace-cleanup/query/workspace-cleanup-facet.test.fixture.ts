import type { WorkspaceCleanupCandidate } from '../../../../../shared/workspace-cleanup/workspace-cleanup'

export const FACET_NOW = 1_700_000_000_000
export const DAY = 24 * 60 * 60 * 1000

export function makeFacetCandidate(
  overrides: Partial<WorkspaceCleanupCandidate> = {}
): WorkspaceCleanupCandidate {
  return {
    worktreeId: 'repo-1::/repo/alpha',
    repoId: 'repo-1',
    repoName: 'Repo',
    connectionId: null,
    displayName: 'alpha',
    branch: 'refs/heads/alpha',
    path: '/repo/alpha',
    reasons: ['inactive'],
    blockers: [],
    lastActivityAt: FACET_NOW - 40 * DAY,
    localContext: {
      terminalTabCount: 0,
      cleanEditorTabCount: 0,
      browserTabCount: 0,
      diffCommentCount: 0,
      newestDiffCommentAt: null,
      finishedAgentCount: 0
    },
    git: { clean: true, upstreamAhead: 0, upstreamBehind: 0, checkedAt: FACET_NOW },
    fingerprint: 'fingerprint',
    ...overrides
  }
}
