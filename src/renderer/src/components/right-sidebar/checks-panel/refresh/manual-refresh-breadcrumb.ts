import { useAppStore } from '@/store/index'
import type { HostedReviewProvider } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { recordChecksPanelPRRefreshBreadcrumb } from './checks-panel-pr-refresh-breadcrumb'
import type { ChecksPanelGroups } from '../panel/panel-groups'

export function recordManualRefreshBreadcrumb(
  { workspace, review }: Pick<ChecksPanelGroups, 'workspace' | 'review'>,
  repoId: string,
  provider: HostedReviewProvider,
  progress:
    | { event: 'start' }
    | { event: 'done'; outcome: string; durationMs: number; currentRequest: boolean }
): void {
  const { activeWorktreeId, branch } = workspace
  const { activeGitLabReview, pr, prCacheKey, prNumber } = review
  recordChecksPanelPRRefreshBreadcrumb({
    provider,
    repoId,
    worktreeId: activeWorktreeId,
    branch,
    prCacheKey,
    prNumber: activeGitLabReview?.number ?? prNumber,
    prState: activeGitLabReview?.state ?? pr?.state,
    prChecksStatus: pr?.checksStatus,
    refreshState: prCacheKey ? useAppStore.getState().prRefreshStates[prCacheKey] : null,
    ...progress
  })
}
