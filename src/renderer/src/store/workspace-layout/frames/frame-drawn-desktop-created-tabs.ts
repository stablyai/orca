// Project tabs a server's frames do not place into its current groups; keep this outside the record so store slices need no frame-runtime imports.

import { pairedFloatingChatIds } from '@/runtime/web-session-tabs-sync/identity/mirror-row-ownership'
import { isFrameDrawnServerWorkspace } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { mirroredRuntimeEnvironmentIdForWorkspace } from '@/runtime/web-session-tabs-sync/workspace-selection/mirrored-workspace-owner'
import { useAppStore } from '@/store/index'
import { desktopCreatedServerTabEnvironments } from './desktop-created-server-tabs'
import { pairedDesktopBrowserTab } from './paired-desktop-browser-tabs'

/** By tab-bar or entity id: a tab this desktop created, or another computer's streamed page or
 *  floating chat. Such a tab moves only within the layout owner's groups: it never splits off. */
export function isTabUnplacedByServerFrames(workspace: string, id: string): boolean {
  if (
    desktopCreatedServerTabEnvironments(workspace, id).some((environmentId) =>
      isFrameDrawnServerWorkspace(environmentId, workspace)
    )
  ) {
    return true
  }
  const state = useAppStore.getState()
  if (pairedFloatingChatIds(state, workspace).has(id)) {
    return true
  }
  const server = mirroredRuntimeEnvironmentIdForWorkspace(state, workspace)
  return (
    server !== null &&
    isFrameDrawnServerWorkspace(server, workspace) &&
    pairedDesktopBrowserTab(state, workspace, id, server) !== null
  )
}

/** A group's tabs the server's group has too. */
export function serverTabCount(workspace: string, tabOrder: readonly string[]): number {
  return tabOrder.filter((id) => !isTabUnplacedByServerFrames(workspace, id)).length
}
