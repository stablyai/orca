import { useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { getWorktreeGitIdentityDisplay } from '../../../../../../shared/worktree/row-display/git-identity-display'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { WorkspaceAttachment, Worktree } from '../../../../../../shared/worktree/types'
import type { WorktreeCardPrDisplay } from './worktree-card-pr-display'
import { getWorkspaceReferenceRequest } from './workspace-reference-details'
import { canReadWorkspaceReferenceReview } from './workspace-reference-review-source'
import { canUseWorkspaceReviewForChecks } from '../metadata/worktree-attachment-editing'
import { BitbucketMergeabilitySummary } from './BitbucketMergeabilitySummary'

export function WorktreeCardBitbucketMergeability({
  workspace,
  item,
  review,
  cacheSource,
  stale
}: {
  workspace: Worktree
  item: WorkspaceAttachment
  cacheSource: 'branch' | 'reference'
  stale?: boolean
  review: WorktreeCardPrDisplay | null
}): React.JSX.Element {
  const t = useTranslate()
  const repo = useAppStoreKey('repos', (repos) =>
    repos.find((repo) => repo.id === workspace.repoId)
  )
  const [refreshing, setRefreshing] = useState(false)
  const [failed, setFailed] = useState(false)
  const canRefresh = canUseWorkspaceReviewForChecks(item, repo, review?.provider)
  const refresh = async () => {
    if (!repo || !canRefresh || refreshing) {
      return
    }
    const request = getWorkspaceReferenceRequest(item, workspace, repo)
    if (!canReadWorkspaceReferenceReview(request, review?.provider)) {
      return
    }
    setRefreshing(true)
    setFailed(false)
    try {
      const identity = getWorktreeGitIdentityDisplay(workspace)
      const branch = identity?.kind === 'branch' ? identity.branchName : ''
      await appStoreActions.fetchHostedReviewForBranch(repo.path, branch, {
        ...(cacheSource === 'reference'
          ? { exactReviewKey: request.key, linkedBitbucketPR: item.number }
          : { currentHeadOid: workspace.head }),
        repoId: repo.id,
        repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
        active: true,
        userRefresh: true,
        wakeWslDistro: true
      })
    } catch {
      setFailed(true)
    }
    setRefreshing(false)
  }
  return (
    <div className="space-y-1">
      <BitbucketMergeabilitySummary
        summary={
          !stale && !failed && review && 'bitbucketMergeability' in review
            ? review.bitbucketMergeability
            : undefined
        }
      />
      <Button
        variant="ghost"
        size="xs"
        disabled={!canRefresh || refreshing}
        onClick={() => void refresh()}
      >
        {refreshing
          ? t('bitbucket.mergeability.refreshing', 'Refreshing mergeability…')
          : t('bitbucket.mergeability.refresh', 'Refresh mergeability')}
      </Button>
    </div>
  )
}
