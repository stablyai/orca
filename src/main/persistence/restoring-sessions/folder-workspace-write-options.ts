import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { DiffCommentBaseMutation } from '../../../shared/file-review/diff-comment-mutation'
import type { WorkspaceAttachmentMutation } from '../../../shared/workspace-attachments/workspace-attachment-mutation'

export type FolderWorkspacePersistenceUpdates = Partial<
  Pick<
    FolderWorkspace,
    | 'name'
    | 'folderPath'
    | 'linkedTask'
    | 'linkedItems'
    | 'linkedTaskSourceContext'
    | 'comment'
    | 'isArchived'
    | 'isUnread'
    | 'isPinned'
    | 'sortOrder'
    | 'manualOrder'
    | 'workspaceStatus'
    | 'createdWithAgent'
    | 'pendingFirstAgentMessageRename'
    | 'firstAgentMessageRenameError'
    | 'lastActivityAt'
    | 'smartTier'
    | 'smartAt'
    | 'lastTerminalUseAt'
    | 'diffComments'
    | 'externalConversations'
    | 'botOwner'
  >
> &
  WorkspaceAttachmentMutation &
  DiffCommentBaseMutation & { deletedAt?: number | null }
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import {
  type StateWriteOptions,
  withUnreadStateHint,
  workspaceLinkWriteOptions
} from '../loading-store/profile-writing/write-scheduling'

/** What one folder workspace update tells write observers about its links and unread flags. */
export function applyFolderWorkspaceDeletedAt(
  workspace: FolderWorkspace,
  deletedAt: number | null | undefined
): void {
  if (deletedAt === null) {
    delete workspace.deletedAt
  } else if (typeof deletedAt === 'number' && Number.isFinite(deletedAt)) {
    workspace.deletedAt = deletedAt
  }
}

export function folderWorkspaceWriteOptions(
  workspace: FolderWorkspace,
  updates: Partial<Pick<FolderWorkspace, 'externalConversations' | 'sortOrder' | 'name'>>,
  previous: Pick<FolderWorkspace, 'isUnread' | 'isArchived' | 'folderPath'>
): StateWriteOptions | undefined {
  const linkOptions = workspaceLinkWriteOptions(
    { worktreeId: folderWorkspaceKey(workspace.id), sshHostId: null },
    'externalConversations' in updates,
    workspace.externalConversations,
    updates.sortOrder === undefined && updates.name === undefined
  )
  const options: StateWriteOptions | undefined =
    updates.externalConversations !== undefined && Object.keys(updates).length === 1
      ? { ...linkOptions, onlyExternalConversationLinks: true }
      : linkOptions
  // A retired source server's folders are hidden by path, so a move can change the count.
  return previous.folderPath === workspace.folderPath
    ? withUnreadStateHint(options, previous, workspace)
    : options
}
