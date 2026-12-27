import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import type { RemoteServerLayoutManager } from './remote-server-layout-client'
import { applyRemoteDesktopOverlayPatch } from './remote-server-overlay-drafts'

/** The user removed a project here: whatever its workspaces held on this desktop goes too. */
export function forgetRemovedProjectWorkspaces(
  layouts: Pick<RemoteServerLayoutManager, 'cacheFor' | 'shareForWindow' | 'partitions'>,
  envId: string,
  repoId: string
): void {
  const known = new Set([
    ...(layouts.cacheFor(envId)?.keys() ?? []),
    ...layouts.partitions.overlay.draftWorkspaceKeys(envId)
  ])
  applyRemoteDesktopOverlayPatch(layouts, envId, MAIN_WINDOW_KEY, {
    workspacesRemoved: [...known].filter((key) => getRepoIdFromWorktreeId(key) === repoId)
  })
}
