import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { WorkspaceAttachmentMutation } from '../../../shared/workspace-attachments/workspace-attachment-mutation'
import type { DiffCommentBaseMutation } from '../../../shared/file-review/diff-comment-mutation'
import type { AgentAccountPinUpdates } from '../../../shared/agent-accounts/agent-account-pin'

/** The fields a folder workspace write may change. */
export type FolderWorkspaceUpdates = Partial<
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
  DiffCommentBaseMutation &
  AgentAccountPinUpdates
