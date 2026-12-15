import type { useAppStore } from '@/store'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'

/** Whether the session answers a Slack thread, per the links its folder workspace keeps. */
export function isSlackThreadSession(
  state: ReturnType<typeof useAppStore.getState>,
  workspaceId: string,
  sessionId: string
): boolean {
  const scope = parseWorkspaceKey(workspaceId)
  const folderId = scope?.type === 'folder' ? scope.folderWorkspaceId : null
  return (
    folderId !== null &&
    (selectFolderWorkspaces(state) ?? []).some(
      (workspace) =>
        workspace.id === folderId &&
        workspace.externalConversations?.some(
          (link) => link.sessionId === sessionId && link.source === 'slack'
        )
    )
  )
}
