import { clipActivityTitle } from '../../shared/bots/bot-activity-recorded-workers'
import type { BotChatTreeChat, BotChatTreeWorker } from '../../shared/bots/bot-chat-tree'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'

/** Read names after projection so a rename reaches cached finished workers without changing shared rows. */
export function withBotChatWorkspaceNames<T extends { chats: BotChatTreeChat[] }>(
  read: T,
  store: Pick<RuntimeStore, 'peekWorktreeMetaForHost' | 'getFolderWorkspace'>,
  homeFolderId: string
): T {
  const label = (worker: BotChatTreeWorker): BotChatTreeWorker => {
    if (!worker.worktreeId || worker.host !== 'local' || worker.hostId) {
      return worker
    }
    const scope = parseWorkspaceKey(worker.worktreeId)
    let name: string | undefined
    if (scope?.type === 'folder') {
      if (scope.folderWorkspaceId !== homeFolderId) {
        name = store.getFolderWorkspace?.(scope.folderWorkspaceId)?.name
      }
    } else {
      const meta = store.peekWorktreeMetaForHost?.(
        scope?.worktreeId ?? worker.worktreeId,
        LOCAL_EXECUTION_HOST_ID
      )
      if (meta?.displayNameIsPinned) {
        name = meta.displayName
      }
    }
    const workspaceDisplayName = name?.trim()
    return workspaceDisplayName
      ? { ...worker, workspaceDisplayName: clipActivityTitle(workspaceDisplayName) }
      : worker
  }
  return {
    ...read,
    chats: read.chats.map((chat) => ({
      ...chat,
      running: chat.running.map(label),
      finished: chat.finished.map(label)
    }))
  }
}
