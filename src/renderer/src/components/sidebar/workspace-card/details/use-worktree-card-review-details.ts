import { useState } from 'react'
import { getWorkspaceAttachmentSourceContext } from '@/lib/workspace/references/workspace-attachment-source-result'
import { getWorkspaceReferenceLinearWorkspaceId } from '@/lib/workspace/references/workspace-reference-details'
import { getWorktreeGitIdentityDisplay } from '../../../../../../shared/worktree/row-display/git-identity-display'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { issueCacheKey as getIssueCacheKey } from '@/store/github/cache/cache-identity'
import { isThreadWorktree } from '#shared/folder-workspaces/thread-home-worktree'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import { streamShortName } from '../../../../../../shared/perforce/workspace-copy/workspace-copy-name-rules'
import {
  areTaskSourceContextsEqual,
  getTaskSourceCacheScope
} from '../../../../../../shared/work-items/task-source-context'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { getWorktreeGitHubIssueRepository } from '../../../../../../shared/worktree/github-issue-repository'
import {
  getWorktreeCardReviewCacheKeys,
  resolveWorktreeCardReview
} from '../review/worktree-card-review-resolution'
import {
  getCardReviewReferenceRequest,
  pickCurrentCardReview
} from '../review/worktree-card-current-review'
import type { WorktreeCardProps } from '../controller/worktree-card-model'
import type { useWorktreeCardFoundation } from '../controller/use-worktree-card-foundation'
import { useTranslate } from '@/i18n/use-translate'

type Foundation = ReturnType<typeof useWorktreeCardFoundation>

export function useWorktreeCardReviewDetails({
  worktree,
  repo,
  hasProjectGroups,
  cardProps,
  newCardStyle
}: Pick<WorktreeCardProps, 'worktree' | 'repo'> &
  Pick<Foundation, 'hasProjectGroups' | 'cardProps' | 'newCardStyle'>) {
  const t = useTranslate()
  const gitIdentityDisplay = getWorktreeGitIdentityDisplay(worktree)
  const detachedHeadDisplay = gitIdentityDisplay?.kind === 'detached' ? gitIdentityDisplay : null
  const branch = gitIdentityDisplay?.kind === 'branch' ? gitIdentityDisplay.branchName : ''
  const folderWorkspaceId = worktree.id.startsWith('folder:')
    ? parseWorkspaceKey(worktree.id)?.type === 'folder'
      ? worktree.id.slice('folder:'.length)
      : null
    : null
  const isFolder = repo ? isFolderRepo(repo) : folderWorkspaceId !== null
  const isThread = folderWorkspaceId !== null && isThreadWorktree(worktree)
  const hasPathIdentityEnabled = cardProps.includes('branch')
  const branchIdentityDisplay = !isFolder && branch.length > 0 ? branch : undefined
  // Why: without project groups a folder path is opt-in (Card display › Folder path), so hovers and
  // cards that never showed it keep hiding it until someone turns that row on.
  const folderPathIdentityDisplay =
    isFolder &&
    !isThread &&
    (hasProjectGroups || hasPathIdentityEnabled) &&
    worktree.path.trim().length > 0
      ? worktree.path
      : undefined
  // A Perforce copy's stream is its branch; it stays out of `branch` so no PR lookup runs for it.
  const perforceStreamIdentityDisplay =
    isFolder && worktree.perforceStream ? streamShortName(worktree.perforceStream) : undefined
  const identityDisplay =
    branchIdentityDisplay ?? perforceStreamIdentityDisplay ?? folderPathIdentityDisplay
  const showIdentityInNewCard = newCardStyle && hasPathIdentityEnabled && Boolean(identityDisplay)
  const folderMetaRowContent = newCardStyle
    ? hasPathIdentityEnabled && Boolean(perforceStreamIdentityDisplay ?? folderPathIdentityDisplay)
    : isFolder && !isThread
  // An owned repo scopes both caches even when local. Focused-server fallback is for missing owners.
  const { hostedReviewCacheKey, prCacheKey } = getWorktreeCardReviewCacheKeys(worktree, repo, null)
  const issueCacheKey =
    repo && worktree.linkedIssue
      ? getIssueCacheKey({
          repoPath: repo.path,
          repoId: repo.id,
          issueNumber: worktree.linkedIssue,
          settings: null,
          connectionId: repo.connectionId,
          executionHostId: repo.executionHostId,
          hasRepoOwner: true,
          ownerRepo: getWorktreeGitHubIssueRepository(worktree)
        })
      : ''
  // Saved workspace bindings keep equal Linear identifiers separate.
  const nextLinearSourceContext = worktree.linkedLinearIssue
    ? getWorkspaceAttachmentSourceContext('linear', repo, worktree)
    : null
  // Preserve equal source-context identity so metadata writes do not retrigger Linear fetches.
  const [linearSourceContext, setLinearSourceContext] = useState(nextLinearSourceContext)
  if (!areTaskSourceContextsEqual(linearSourceContext, nextLinearSourceContext)) {
    setLinearSourceContext(nextLinearSourceContext)
  }
  const linearWorkspaceId = getWorkspaceReferenceLinearWorkspaceId(
    worktree.linkedLinearIssueWorkspaceId,
    linearSourceContext
  )
  const linearCachePrefix = linearSourceContext
    ? getTaskSourceCacheScope(linearSourceContext)
    : null
  const linearIssueCacheKey = worktree.linkedLinearIssue
    ? linearCachePrefix
      ? `${linearCachePrefix}::${linearWorkspaceId}::${worktree.linkedLinearIssue}`
      : `${linearWorkspaceId}::${worktree.linkedLinearIssue}`
    : ''

  // Subscribe to ONLY the specific cache key when linked, avoiding subscriptions on unlinked cards.
  const hostedReviewEntry = useAppStoreKeyWhen(
    Boolean(hostedReviewCacheKey),
    'hostedReviewCache',
    (cache) => cache[hostedReviewCacheKey],
    undefined
  )
  const prCacheEntry = useAppStoreKeyWhen(
    Boolean(prCacheKey),
    'prCache',
    (cache) => cache?.[prCacheKey],
    undefined
  )
  const issueEntry = useAppStoreKeyWhen(
    Boolean(issueCacheKey),
    'issueCache',
    (cache) => cache[issueCacheKey],
    undefined
  )
  const linearIssueEntry = useAppStoreKeyWhen(
    Boolean(linearIssueCacheKey),
    'linearIssueCache',
    (cache) => cache[linearIssueCacheKey],
    undefined
  )
  const linkedLinearIssue = worktree.linkedLinearIssue
  const linearIssueFallbackEntry = useAppStoreKeyWhen(
    !linearSourceContext && Boolean(linkedLinearIssue),
    'linearIssueCache',
    (cache) => (linkedLinearIssue ? cache[linkedLinearIssue] : undefined),
    undefined
  )

  const {
    linkedGitHubPR,
    linkedGitLabMR,
    linkedBitbucketPR,
    linkedAzureDevOpsPR,
    linkedGiteaPR,
    cachedBranchFallbackGitHubPRNumber,
    prDisplay: branchPrDisplay,
    prDisplayFetchedAt
  } = resolveWorktreeCardReview(worktree, hostedReviewEntry, prCacheEntry, t)
  const linkedReviewRequest = getCardReviewReferenceRequest(worktree, repo, branchPrDisplay)
  const linkedReviewKey = linkedReviewRequest?.key ?? ''
  const linkedReviewEntry = useAppStoreKeyWhen(
    Boolean(linkedReviewKey),
    'hostedReviewCache',
    (cache) => cache[linkedReviewKey],
    undefined
  )
  const prDisplay = pickCurrentCardReview(
    branchPrDisplay,
    prDisplayFetchedAt,
    linkedReviewRequest,
    linkedReviewEntry
  )

  return {
    detachedHeadDisplay,
    branch,
    folderWorkspaceId,
    isFolder,
    branchIdentityDisplay,
    isThread,
    folderPathIdentityDisplay,
    identityDisplay,
    showIdentityInNewCard,
    folderMetaRowContent,
    hostedReviewCacheKey,
    issueCacheKey,
    issueEntry,
    linearIssueEntry,
    linearIssueFallbackEntry,
    linearSourceContext,
    linearWorkspaceId,
    linkedGitHubPR,
    linkedGitLabMR,
    linkedBitbucketPR,
    linkedAzureDevOpsPR,
    linkedGiteaPR,
    cachedBranchFallbackGitHubPRNumber,
    prDisplay
  }
}
