import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { notifyWorkspaceOwnershipGone } from '../window-ownership-item-gone'
import {
  type StateWriteOptions,
  withUnreadStateHint,
  workspaceLinkWriteOptions
} from '../loading-store/profile-writing/write-scheduling'

/** Notify window ownership when a folder workspace is archived or removed. */
export function notifyFolderWorkspaceOwnershipGone(
  workspace: Pick<FolderWorkspace, 'executionHostId'> | undefined,
  id: string
): void {
  notifyWorkspaceOwnershipGone(
    workspace?.executionHostId ?? LOCAL_EXECUTION_HOST_ID,
    folderWorkspaceKey(id)
  )
}

const reads = new WeakMap<FolderWorkspace, number>()
let readSequence = 0

/** An explicit read wins over earlier news whose workspace was still being resolved. */
export function captureFolderWorkspaceReads() {
  const before = readSequence
  return (workspace: FolderWorkspace) => (reads.get(workspace) ?? 0) > before
}

/** What one folder workspace update tells write observers about its links and unread flags. */
export function folderWorkspaceWriteOptions(
  workspace: FolderWorkspace,
  updates: Partial<
    Pick<FolderWorkspace, 'externalConversations' | 'sortOrder' | 'name' | 'isUnread'>
  >,
  previous: Pick<FolderWorkspace, 'isUnread' | 'isArchived' | 'folderPath'>
): StateWriteOptions | undefined {
  if (updates.isUnread === false) {
    reads.set(workspace, ++readSequence)
  }
  if (workspace.isArchived && !previous.isArchived) {
    notifyFolderWorkspaceOwnershipGone(workspace, workspace.id)
  }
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
