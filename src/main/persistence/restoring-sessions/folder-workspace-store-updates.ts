import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { WorkspaceAttachmentMutation } from '../../../shared/workspace-attachments/workspace-attachment-mutation'
import type { DiffCommentBaseMutation } from '../../../shared/file-review/diff-comment-mutation'

/** The fields `updateFolderWorkspace` writes; anything else in an update is ignored. */
export type FolderWorkspaceStoreUpdates = Partial<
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
    | 'rowColor'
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
  DiffCommentBaseMutation
