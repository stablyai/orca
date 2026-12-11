import type { MobileDiffReviewMutation } from '../../../../shared/file-review/diff-comment-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { GitPushTarget, WorkspaceBotOwner } from '../../../../shared/worktree/types'
import type { CrossStoreParentRef } from '../../../../shared/worktree/lineage-types'

export type ManagedWorktreeMetaUpdates = Omit<Partial<WorktreeMeta>, 'pushTarget'> & {
  pushTarget?: GitPushTarget | null
  handedOverBotOwner?: WorkspaceBotOwner
  lineage?: {
    parentWorktree?: string
    /** path: and name: in parentWorktree may name a folder workspace. */
    matchFolderWorkspaces?: boolean
    crossStoreParent?: CrossStoreParentRef
    crossStoreParentIsBotHome?: true
    noParent?: boolean
    /** Write only while the current parent is this workspace key; else refuse, so a newer move stands. */
    ifParentWorkspace?: string
  }
  /** Incremental tag edits, applied against the stored tags at write time. */
  tagChanges?: { add?: string[]; remove?: string[] }
} & MobileDiffReviewMutation
