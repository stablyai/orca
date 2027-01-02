import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { forgetNativeChatCliForkOriginsForWorktree } from '@/lib/agent-session/resume/cli-fork/native-chat-cli-fork-origins'
import type { FolderWorkspaceDeleteOptions } from '../repos/repo-state'
import { wslMovedFolderChatSession } from '../repos/wsl-moved-folder-chats'
import { worktreePurgeClosedFileIds } from '../slices/worktrees/teardown/purge/worktree-purge-closed-files'
import * as chatDrafts from '../slices/worktrees/teardown/removed-worktree-chat-drafts'
import {
  flushPurgedWorkspaceEdits,
  noticeRemovedUnsavedFiles
} from '../slices/worktrees/teardown/removed-workspace-unsaved-files'
import type { AppStoreGet } from '../types'

/** Drops what this window still holds for a folder workspace that no host lists any more. */
export async function cleanUpRemovedFolderWorkspace(
  get: AppStoreGet,
  folderWorkspaceId: string,
  ownerHostId: ExecutionHostId,
  chatDraftKeys: ReturnType<typeof chatDrafts.captureWorkspaceChatDraftKeys>,
  options: FolderWorkspaceDeleteOptions | undefined
): Promise<void> {
  const workspaceKey = folderWorkspaceKey(folderWorkspaceId)
  // Folder/worktree browser registry keys coincide; retire Chromium guests before renderer cleanup.
  await Promise.resolve(get().shutdownWorktreeBrowsers(workspaceKey))
  // Why here too: a server-hosted folder's local pages use this desktop's profile, which the server can't reach.
  void get().deleteManagedBrowserSessionProfile({ kind: 'worktree', id: workspaceKey })
  const keptChats =
    ownerHostId === LOCAL_EXECUTION_HOST_ID ? null : wslMovedFolderChatSession(get(), workspaceKey)
  if (options?.confirmedDiscards) {
    const purged = [{ id: workspaceKey, hostId: ownerHostId }]
    flushPurgedWorkspaceEdits(get(), purged)
    noticeRemovedUnsavedFiles(
      get(),
      worktreePurgeClosedFileIds(get(), purged),
      options.confirmedDiscards
    )
  }
  get().purgeWorktreeTerminalState([workspaceKey])
  if (keptChats) {
    const keys = [workspaceKey]
    get().hydrateTabsSession(keptChats, {
      replaceWorkspaceKeys: keys,
      wslMovedChatWorkspaceKeys: keys
    })
  }
  forgetNativeChatCliForkOriginsForWorktree(workspaceKey)
  chatDrafts.deleteWorkspaceChatDrafts(chatDraftKeys, {
    preserveUnsentChatDrafts: options?.threadDelete?.preserveUnsentChatDrafts
  })
}
