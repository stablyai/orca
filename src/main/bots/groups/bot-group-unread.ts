import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { MultiAgentNotificationMode } from '#shared/notifications/notification-settings-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'

export type GroupUnreadRuntime = {
  parts: {
    sidebar: {
      sidebarFacts?: {
        sortStamps: {
          noteWorkspaceNews: (workspaceId: string, at: number) => void | Promise<void>
        }
      } | null
    }
    host: {
      requireStore: () => {
        getFolderWorkspace: (id: string) => FolderWorkspace | undefined
        getSettings?: () => {
          notifications?: { multiAgentNotificationMode?: MultiAgentNotificationMode }
        }
      }
    }
  }
  updateFolderWorkspace: (
    id: string,
    patch: { isUnread: boolean; lastActivityAt: number }
  ) => Promise<unknown>
}

/** A member answered, here or on another computer: its group's row is unread. */
export async function markGroupUnread(
  runtime: GroupUnreadRuntime,
  folderWorkspaceId: string,
  at: number
): Promise<void> {
  const facts = runtime.parts.sidebar.sidebarFacts
  if (facts) {
    return facts.sortStamps.noteWorkspaceNews(folderWorkspaceKey(folderWorkspaceId), at)
  }
  // An answer's mail can be older than what the group did since.
  const current = runtime.parts.host
    .requireStore()
    .getFolderWorkspace(folderWorkspaceId)?.lastActivityAt
  await runtime.updateFolderWorkspace(folderWorkspaceId, {
    isUnread: true,
    lastActivityAt: Math.max(at, current ?? 0)
  })
}
