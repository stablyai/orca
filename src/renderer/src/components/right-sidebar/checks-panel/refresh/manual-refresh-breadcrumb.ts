import { useAppStore } from '@/store/index'
import type { HostedReviewProvider } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { recordChecksPanelPRRefreshBreadcrumb } from './checks-panel-pr-refresh-breadcrumb'
import type { ChecksPanelManualRefreshInput } from './manual-refresh-dependencies'

export function recordManualRefreshBreadcrumb(
  model: ChecksPanelManualRefreshInput,
  repoId: string,
  provider: HostedReviewProvider,
  progress:
    | { event: 'start' }
    | { event: 'done'; outcome: string; durationMs: number; currentRequest: boolean }
): void {
  const { activeGitLabReview, activeWorktreeId, branch, pr, prCacheKey, prNumber } = model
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
