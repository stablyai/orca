import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { WorkspaceShare } from '../../../shared/window-ownership/window-group-claims'
import { projectLayoutGroups } from '../../../shared/workspace-layout/client-views/workspace-layout-group-projection'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { RemoteServerLayoutCache } from './remote-server-layout-cache'

/** Whether a file's tab is still on the server outside `windowKey`'s share, so its unsaved text went along. */
export function createDraftHeldOutsideWindowCheck(
  cache: RemoteServerLayoutCache | undefined,
  shareForWindow: (windowKey: string, ws: WorkspaceIdentity) => WorkspaceShare,
  envId: string,
  windowKey: string,
  isMovedText: (workspaceKey: string, filePath: string | undefined) => boolean
): ((draftTabKey: string) => boolean) | undefined {
  return (draftTabKey) => {
    const [workspaceKey = '', filePath] = draftTabKey.split('\0')
    const layout = cache?.get(workspaceKey)
    const share = shareForWindow(
      windowKey,
      workspaceIdentityOf(toRuntimeExecutionHostId(envId), workspaceKey)
    )
    if (!layout) {
      // Not connected since the start: a window without the workspace lost it to another one.
      return !cache?.hadLiveSnapshot && share.kind === 'none'
    }
    if (share.kind === 'all') {
      return false
    }
    const shows = (groups: PublishedWorkspaceLayout['groups']): boolean =>
      projectLayoutGroups(layout, new Set(groups.map((group) => group.id))).editorFiles.some(
        (file) => file.filePath === filePath
      )
    // The server may never have listed a moved text's tab, and the window that has it now may not have read it.
    if (share.kind === 'none') {
      return shows(layout.groups) || isMovedText(workspaceKey, filePath)
    }
    // Still here too: the text was saved or discarded, not moved.
    return (
      !shows(layout.groups.filter((group) => share.groupIds.has(group.id))) &&
      shows(layout.groups.filter((group) => !share.groupIds.has(group.id)))
    )
  }
}
