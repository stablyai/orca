import type { Worktree } from '../../../../../../shared/worktree/types'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { WorkspaceAttachmentMetadata } from '#shared/workspace-attachments/workspace-attachment-legacy'
import type { WorkspaceAttachmentMutation } from '#shared/workspace-attachments/workspace-attachment-mutation'
import { normalizeWorkspaceAttachmentUpdate } from '#shared/workspace-attachments/workspace-attachments'
import type { AppState } from '@/store/types'

export type EditMetaAfterSaveUpdates = Partial<WorktreeMeta> & WorkspaceAttachmentMutation

type GitHubPRLinkModalWorktree = Pick<
  Worktree,
  'repoId' | 'hostId' | 'displayName' | 'linkedIssue' | 'comment'
> &
  WorkspaceAttachmentMetadata

export function resolveSavedLinkedReviewUpdates(
  worktree: WorkspaceAttachmentMetadata,
  updates: EditMetaAfterSaveUpdates | undefined
): Partial<WorktreeMeta> {
  return updates ? normalizeWorkspaceAttachmentUpdate(worktree, updates) : {}
}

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
          afterSave: async ({ updates }: { updates?: EditMetaAfterSaveUpdates }) => {
            const normalized = resolveSavedLinkedReviewUpdates(worktree, updates)
            const nextLinkedPR =
              typeof updates?.linkedPR === 'number'
                ? updates.linkedPR
                : typeof normalized.linkedPR === 'number' &&
                    normalized.linkedPR !== (worktree.linkedPR ?? null)
                  ? normalized.linkedPR
                  : null
            if (nextLinkedPR !== null) {
              await afterLinked(nextLinkedPR)
            }
          }
        }
      : {})
  })
}
