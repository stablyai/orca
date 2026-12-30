import type { Worktree } from '../../../../../../shared/worktree/types'
import { appStoreActions } from '@/store/actions'
import type { AppState } from '@/store/types'

type GitHubPRLinkModalWorktree = Pick<
  Worktree,
  'repoId' | 'hostId' | 'displayName' | 'linkedIssue' | 'comment' | 'linkedPR'
>

export function openGitHubPRLinkModal({
  openModal,
  worktree,
  worktreeId,
  currentPR,
  suppressHostedReviewRefresh = false,
  afterLinked
}: {
  openModal: AppState['openModal']
  worktree: GitHubPRLinkModalWorktree
  worktreeId: string
  currentPR: number
  suppressHostedReviewRefresh?: boolean
  afterLinked?: (linkedPR: number) => void | Promise<void>
}): void {
  openModal('edit-meta', {
    worktreeId,
    // Pin the owner because workspace IDs can repeat across hosts.
    repoId: worktree.repoId,
    executionHostId: worktree.hostId,
    currentDisplayName: worktree.displayName,
    currentIssue: worktree.linkedIssue,
    reviewProvider: 'github',
    currentReview: currentPR,
    currentComment: worktree.comment,
    focus: 'pr',
    ...(suppressHostedReviewRefresh ? { suppressHostedReviewRefresh: true } : {}),
    ...(afterLinked
      ? {
          afterSave: async () => {
            // Read back what was saved: another client may have edited the links while the dialog was open.
            const savedPR = appStoreActions.getKnownWorktreeById(
              worktreeId,
              worktree.hostId
            )?.linkedPR
            if (typeof savedPR === 'number' && savedPR !== worktree.linkedPR) {
              await afterLinked(savedPR)
            }
          }
        }
      : {})
  })
}
