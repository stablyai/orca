import { useAppStore } from '@/store/index'
import { chatFolderFileReference } from '../../../../../../shared/native-chat/input/composer/native-chat-mention-folder'
import { findNativeChatTabOwnerWorktreeId } from '@/lib/agent-session/tab-identity/native-chat-tab-owner'
import { workspaceFileRoot } from '@/lib/files/search/workspace-file-root'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { findNativeChatMovedCheckout } from '../../pane/routing/native-chat-moved-checkout'
import {
  resolveNativeChatSessionFolder,
  resolveNativeChatTabDirectory
} from '../../pane/routing/native-chat-tab-directory'

/** The `@` token for a picked workspace file, written from the sub-folder the chat runs in; undefined
 *  keeps the workspace-relative default. Read at pick time, so typing subscribes to nothing. */
export function nativeChatFileMentionToken(tabId: string, path: string): string | undefined {
  const state = useAppStore.getState()
  const worktreeId = findNativeChatTabOwnerWorktreeId(state, tabId)
  const folder = worktreeId && resolveNativeChatSessionFolder(state, tabId, worktreeId)
  // The list shows the files of the workspace that holds a moved chat's folder.
  const root =
    folder &&
    (workspaceFileRoot(
      findNativeChatMovedCheckout(
        state,
        tabId,
        worktreeId,
        getKnownExecutionHostIdForWorktree(state, worktreeId)
      )
    ) ??
      resolveNativeChatTabDirectory(state, tabId, worktreeId))
  return folder && root ? chatFolderFileReference(path, root, folder) : undefined
}
