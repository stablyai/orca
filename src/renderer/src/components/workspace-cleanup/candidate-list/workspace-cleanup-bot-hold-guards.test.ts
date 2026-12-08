import { describe, expect, it } from 'vitest'
import { getWorkspaceCleanupCandidateIdentity } from '../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import { makeFacetCandidate } from '../query/workspace-cleanup-facet.test.fixture'
import { applyWorkspaceCleanupGitEvidence } from '../candidate-evidence/workspace-cleanup-git-evidence'
import { getWorkspaceCleanupRowNotice } from './workspace-cleanup-row-notice'
import { hasWorkspaceCleanupRiskEscalated } from '@/store/slices/workspace-cleanup/workspace-cleanup-preflight-failures'

describe('manual Review workspaces bot hold renderer guards', () => {
  it('surfaces bot holds on row notice, catches preflight risk escalation, and refreshes holds on targeted scan', () => {
    const clean = makeFacetCandidate({
      worktreeId: 'repo-1::/repo/wt-bot',
      displayName: 'wt-bot',
      blockers: []
    })
    const active = { ...clean, blockers: ['bot-work-active' as const] }
    const unverified = { ...clean, blockers: ['bot-storage-unverified' as const] }

    expect(getWorkspaceCleanupRowNotice(active, 'nothing-local')?.text).toContain('Bot work active')
    expect(getWorkspaceCleanupRowNotice(unverified, 'nothing-local')?.text).toContain(
      'Bot state unverified'
    )
    expect(hasWorkspaceCleanupRiskEscalated(active, clean)).toBe(true)

    const [refreshed] = applyWorkspaceCleanupGitEvidence(
      [{ ...clean, git: { ...clean.git, checkedAt: null } }],
      new Map([
        [
          getWorkspaceCleanupCandidateIdentity(clean),
          { ...active, git: { ...active.git, checkedAt: 999_999_999_999 } }
        ]
      ])
    )
    expect(refreshed?.blockers).toContain('bot-work-active')
  })
})
