import { describe, expect, it } from 'vitest'
import { checksPanelDivergedTwins, getChecksPanelReviewState } from './checks-panel-empty-state'
import { orcaRebaseMarkerFromResult } from '../../source-control/sync/orca-rebase-marker'
import { shouldForcePushWithLeaseForUpstream } from '../../../../../../shared/git/remotes/git-upstream-status'
import type { GitUpstreamStatus } from '../../../../../../shared/git/status/git-status-types'
import type { GitPushTarget } from '../../../../../../shared/worktree/types'

const twins: GitUpstreamStatus = {
  hasUpstream: true,
  upstreamName: 'origin/topic',
  ahead: 1,
  behind: 1,
  hasPatchIdCollision: true,
  pushesToUpstream: true,
  headOid: 'h1',
  upstreamOid: 'u1'
}
const marker = orcaRebaseMarkerFromResult('topic', { integratedUpstreamOid: 'u1', headOid: 'h1' })
const t = (_key: string, fallback: string, vars?: Record<string, unknown>): string =>
  fallback.replace(/\{\{(\w+)\}\}/g, (_m, name: string) => String(vars?.[name] ?? ''))

function stateFor(status: GitUpstreamStatus, rebase = marker, pushTarget?: GitPushTarget) {
  return getChecksPanelReviewState(
    {
      operationLabel: null,
      reviewLabel: 'pull request',
      reviewShortLabel: 'PR',
      providerName: 'GitHub',
      isGitHubProvider: true,
      reviewLookup: 'not_found',
      openReviewUrl: null,
      eligibilityBlockedReason: 'needs_sync',
      confirmedReadiness: false,
      confirmedNeedsPush: false,
      gitStatusPhase: 'ready',
      hasUpstream: true,
      hasCurrentBranch: true,
      requiresForcePushWithLease: shouldForcePushWithLeaseForUpstream(status),
      divergedTwins: checksPanelDivergedTwins(status, rebase, 'topic', pushTarget)
    },
    t
  )
}

describe('Checks panel diverged twins', () => {
  it('offers Pull unless Orca rebase produced the exact local tip', () => {
    expect(stateFor(twins, null)).toMatchObject({
      title: 'Branch has diverged',
      description:
        'origin/topic has another version of your commit. Pull to merge both, or Force Push to keep yours.',
      workflowAction: 'pull_branch'
    })
    expect(stateFor(twins)).toMatchObject({
      title: 'Branch has diverged',
      description: 'Force Push to update origin/topic after rebasing.',
      workflowAction: 'force_push_branch'
    })
    expect(stateFor({ ...twins, headOid: 'moved' }).workflowAction).toBe('pull_branch')
    // A push target other than the upstream would leave the twins in place, so Force Push is not the one step.
    // Unknown or configured-elsewhere push destination (e.g. branch.topic.pushRemote=fork) keeps Pull.
    expect(stateFor({ ...twins, pushesToUpstream: undefined }).workflowAction).toBe('pull_branch')
    const fork = { remoteName: 'fork', branchName: 'topic' }
    expect(stateFor(twins, marker, fork).workflowAction).toBe('pull_branch')
    expect(
      stateFor(twins, marker, { remoteName: 'origin', branchName: 'topic' }).workflowAction
    ).toBe('force_push_branch')
  })

  it('hides Pull and keeps Force Push outline-only on ff-only twins unless Orca rebase resolves on upstream', () => {
    const ffOnlyTwins = { ...twins, pullFastForwardOnly: true }
    expect(stateFor(ffOnlyTwins, null)).toMatchObject({
      title: 'Branch has diverged',
      description:
        'origin/topic has another version of your commit. Merge it in a terminal, or Force Push to keep yours.',
      workflowAction: 'force_push_branch_outline'
    })
    expect(stateFor({ ...ffOnlyTwins, headOid: 'moved' }).workflowAction).toBe(
      'force_push_branch_outline'
    )
    expect(stateFor(ffOnlyTwins)).toMatchObject({
      title: 'Branch has diverged',
      description: 'Force Push to update origin/topic after rebasing.',
      workflowAction: 'force_push_branch'
    })
  })

  it('keeps exact copies and ordinary divergence on their existing states', () => {
    expect(
      stateFor({ ...twins, hasPatchIdCollision: false, behindCommitsArePatchEquivalent: true })
    ).toMatchObject({ title: 'Branch needs force push', workflowAction: 'force_push_branch' })
    expect(stateFor({ ...twins, hasPatchIdCollision: false })).toMatchObject({
      title: 'Branch needs to sync',
      workflowAction: 'sync_branch'
    })
  })
})
