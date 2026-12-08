import { describe, expect, it } from 'vitest'
import { getWorkspaceCleanupCandidateIdentity } from '../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import { makeFacetCandidate } from '../query/workspace-cleanup-facet.test.fixture'
import { applyWorkspaceCleanupGitEvidence } from '../candidate-evidence/workspace-cleanup-git-evidence'
import { getWorkspaceCleanupBlockerLabel } from './workspace-cleanup-candidate-labels'
import { getWorkspaceCleanupRowNotice } from './workspace-cleanup-row-notice'
import { hasWorkspaceCleanupRiskEscalated } from '@/store/slices/workspace-cleanup/workspace-cleanup-preflight-failures'

describe('manual Review workspaces bot hold renderer guards', () => {
  it('surfaces bot holds on row notice, catches preflight escalation, and refreshes holds on targeted scan', () => {
    const clean = makeFacetCandidate({
      worktreeId: 'repo-1::/repo/wt-bot',
      displayName: 'wt-bot',
      blockers: []
    })
    const active = { ...clean, blockers: ['bot-work-active' as const] }
    const unverified = { ...clean, blockers: ['bot-storage-unverified' as const] }

    expect(getWorkspaceCleanupRowNotice(clean, 'nothing-local')).toBeNull()
    expect(getWorkspaceCleanupRowNotice(active, 'nothing-local')).toEqual({
      tone: 'warning',
      text: getWorkspaceCleanupBlockerLabel('bot-work-active')
    })
    expect(getWorkspaceCleanupRowNotice(unverified, 'nothing-local')).toEqual({
      tone: 'warning',
      text: getWorkspaceCleanupBlockerLabel('bot-storage-unverified')
    })
    expect(hasWorkspaceCleanupRiskEscalated(active, clean)).toBe(true)

    const [refreshed] = applyWorkspaceCleanupGitEvidence(
      [{ ...clean, git: { ...clean.git, checkedAt: null } }],
      new Map([
        [
          getWorkspaceCleanupCandidateIdentity(clean),
          { ...active, git: { ...active.git, checkedAt: 9e11 } }
        ]
      ])
    )
    expect(refreshed?.blockers).toContain('bot-work-active')
  })
})
