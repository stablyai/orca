import { describe, expect, it } from 'vitest'
import type { WorkspaceCleanupCandidate } from '#shared/workspace-cleanup/workspace-cleanup'
import { hasWorkspaceCleanupRiskEscalated } from './workspace-cleanup-preflight-failures'

function makeCandidate(
  overrides: Partial<WorkspaceCleanupCandidate> = {}
): WorkspaceCleanupCandidate {
  return {
    worktreeId: 'folder-1::/proj::workspace:11111111-1111-4111-8111-111111111111',
    repoId: 'folder-1',
    repoName: 'Multi-Repo Folder',
    connectionId: null,
    displayName: 'task-1',
    branch: 'feat/task-1',
    path: '/workspaces/task-1',
    reasons: ['merged'],
    blockers: [],
    lastActivityAt: 1_700_000_000_000,
    localContext: {
      terminalTabCount: 0,
      cleanEditorTabCount: 0,
      browserTabCount: 0,
      diffCommentCount: 0,
      newestDiffCommentAt: null
    },
    git: {
      clean: true,
      upstreamAhead: 0,
      upstreamBehind: 0,
      checkedAt: 1_700_000_000_000
    },
    fingerprint: 'fp-1',
    ...overrides
  }
}

describe('hasWorkspaceCleanupRiskEscalated', () => {
  it('flags newly added extra-root-files after user confirmation', () => {
    const approved = makeCandidate({ blockers: [] })
    const rescanned = makeCandidate({
      blockers: ['extra-root-files'],
      git: {
        clean: true,
        upstreamAhead: 0,
        upstreamBehind: 0,
        checkedAt: 1_700_000_000_000,
        extraRootFiles: { count: 1, samplePaths: ['notes.txt'], complete: true }
      }
    })

    expect(hasWorkspaceCleanupRiskEscalated(rescanned, approved)).toBe(true)
  })

  it('does not escalate when extra-root-files was already in the confirmed snapshot', () => {
    const approved = makeCandidate({ blockers: ['extra-root-files'] })
    const rescanned = makeCandidate({ blockers: ['extra-root-files'] })

    expect(hasWorkspaceCleanupRiskEscalated(rescanned, approved)).toBe(false)
  })
})
