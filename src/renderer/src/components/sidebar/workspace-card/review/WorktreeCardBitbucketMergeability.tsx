import { useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { WorkspaceAttachment, Worktree } from '../../../../../../shared/worktree/types'
import type { WorktreeCardPrDisplay } from './worktree-card-pr-display'
import { getWorkspaceReferenceRequest } from './workspace-reference-details'
import { canReadWorkspaceReferenceReview } from './workspace-reference-review-source'
import { BitbucketMergeabilitySummary } from './BitbucketMergeabilitySummary'

export function WorktreeCardBitbucketMergeability({
  workspace,
  item,
  review,
  stale
}: {
  workspace: Worktree
  item: WorkspaceAttachment
  stale?: boolean
  review: WorktreeCardPrDisplay | null
}): React.JSX.Element {
  const t = useTranslate()
  const repo = useAppStoreKey('repos', (repos) =>
    repos.find((repo) => repo.id === workspace.repoId)
  )
  const [refreshing, setRefreshing] = useState(false)
  const [failed, setFailed] = useState(false)
  const request = repo ? getWorkspaceReferenceRequest(item, workspace, repo) : null
  const canRefresh = request && canReadWorkspaceReferenceReview(request, review?.provider)
  const refresh = async () => {
    if (!repo || !request || !canRefresh || refreshing) {
      return
    }
    setRefreshing(true)
    setFailed(false)
    try {
      await appStoreActions.fetchHostedReviewForBranch(repo.path, workspace.branch, {
        exactReviewKey: request.key,
        repoId: repo.id,
        repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
        linkedBitbucketPR: item.number,
        active: true,
        userRefresh: true
      })
    } catch {
      setFailed(true)
    } finally {
      setRefreshing(false)
    }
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
