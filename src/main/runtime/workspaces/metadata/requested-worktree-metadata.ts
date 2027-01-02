import type { MobileDiffReviewMutation } from '../../../../shared/file-review/diff-comment-types'
import type { CrossStoreParentRef } from '../../../../shared/worktree/lineage-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { GitPushTarget, WorkspaceBotOwner } from '../../../../shared/worktree/types'
import type { WorkspaceAttachmentMutation } from '#shared/workspace-attachments/workspace-attachment-mutation'

export type RequestedWorktreeMetadata = Omit<Partial<WorktreeMeta>, 'pushTarget' | 'baseRef'> & {
  pushTarget?: GitPushTarget | null
  baseRef?: string | null
  /** Paired Hand to bot owner stamp; verified against this store's installationId. */
  handedOverBotOwner?: WorkspaceBotOwner
  /** `displayName` is written only while nobody named the workspace. */
  onlyIfNameAutomatic?: boolean
  /** The branch a review belongs to, as its window knows; else the checked-out branch. */
  linkedOnBranch?: string
  lineage?: {
    parentWorktree?: string
    /** path: and name: in parentWorktree may name a folder workspace. */
    matchFolderWorkspaces?: boolean
    crossStoreParent?: CrossStoreParentRef
    crossStoreParentIsBotHome?: true
    noParent?: boolean
    /** Write only while the current parent is this workspace key; else refuse, so a newer move stands. */
    ifParentWorkspace?: string
    /** A bot home as the new parent also becomes the owner; other moves leave the owner alone. */
    takeBotOwnership?: true
  }
} & MobileDiffReviewMutation &
  WorkspaceAttachmentMutation
