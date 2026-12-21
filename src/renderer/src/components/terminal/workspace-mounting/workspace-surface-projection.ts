import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import '../../../lib/workspace/ownership/worktree-runtime-owner-index'
import '../../../lib/workspace/ownership/workspace-catalog-owner-index'

export type WorkspaceSurface = { id: string; path: string }

type FolderWorkspaceSurfaceRow = Pick<
  FolderWorkspace,
  'id' | 'folderPath' | 'connectionId' | 'executionHostId'
>

/** Only explicitly named hosts may win collisions; default-local owner lookup would let unstamped rows mount another host’s path. */
function getStampedFolderWorkspaceHostId(
  workspace: FolderWorkspaceSurfaceRow
): ExecutionHostId | null {
  const namesOwnHost = Boolean(
    parseExecutionHostId(workspace.executionHostId) ?? workspace.connectionId?.trim()
  )
  return namesOwnHost ? getRepoExecutionHostId(workspace) : null
}

/** Workbench state/keys support one surface per bare workspace ID, unlike host-qualified listing catalogs (STA-4343). Collapse only here; Git IDs encode repo/path so first-wins is lossless. */
export function projectWorkspaceSurfaces({
  worktreesById,
  folderWorkspaces,
  activeWorkspaceId,
  activeWorkspaceResolvedHostId,
  gridViewFolderHostIdById
}: {
  worktreesById: ReadonlyMap<string, Pick<Worktree, 'path'>>
  folderWorkspaces: readonly FolderWorkspaceSurfaceRow[]
  /** Read only when `activeWorkspaceResolvedHostId` is set; inert otherwise. */
  activeWorkspaceId: string | null
  /** Resolved (not user-selected) host of the active workspace; the folder tie-break. */
  activeWorkspaceResolvedHostId: ExecutionHostId | null
  /**
   * The same tie-break for grid view folder members other than the active workspace, by surface id.
   * A member whose pinned host no longer lists it gets no surface while another host still does.
   */
  gridViewFolderHostIdById?: ReadonlyMap<string, ExecutionHostId>
}): WorkspaceSurface[] {
  const surfaces: WorkspaceSurface[] = []
  for (const [worktreeId, worktree] of worktreesById) {
    surfaces.push({ id: worktreeId, path: worktree.path })
  }
  const folderSurfaceIndexById = new Map<string, number>()
  const pinnedCopySeen = new Set<string>()
  const otherHostCopySeen = new Set<string>()
  for (const workspace of folderWorkspaces) {
    const id = folderWorkspaceKey(workspace.id)
    const surface = { id, path: workspace.folderPath }
    const pinnedHostId = gridViewFolderHostIdById?.get(id)
    const stampedHostId = pinnedHostId ? getStampedFolderWorkspaceHostId(workspace) : null
    if (stampedHostId) {
      ;(stampedHostId === pinnedHostId ? pinnedCopySeen : otherHostCopySeen).add(id)
    }
    const existingIndex = folderSurfaceIndexById.get(id)
    if (existingIndex === undefined) {
      folderSurfaceIndexById.set(id, surfaces.length)
      surfaces.push(surface)
      continue
    }
    // Opaque folder IDs can collide across paths; use the active resolved host, requiring explicit row host identity, otherwise retain first-wins.
    const preferredHostId =
      activeWorkspaceResolvedHostId && id === activeWorkspaceId
        ? activeWorkspaceResolvedHostId
        : gridViewFolderHostIdById?.get(id)
    if (preferredHostId && getStampedFolderWorkspaceHostId(workspace) === preferredHostId) {
      surfaces[existingIndex] = surface
    } else if (surfaces[existingIndex].path !== surface.path) {
      // Report unresolved path drops: that path becomes PTY cwd when no startupCwd exists.
      console.warn('[workspace-surface] dropping colliding folder path', {
        id,
        kept: surfaces[existingIndex].path,
        dropped: surface.path,
        droppedHost: getRepoExecutionHostId(workspace)
      })
    }
  }
  // Why: another host's copy would stand in under the pinned identity; unmounted, the cell waits for its own host.
  const missingPinnedIds = [...otherHostCopySeen].filter((id) => !pinnedCopySeen.has(id))
  return missingPinnedIds.length > 0
    ? surfaces.filter((surface) => !missingPinnedIds.includes(surface.id))
    : surfaces
}
