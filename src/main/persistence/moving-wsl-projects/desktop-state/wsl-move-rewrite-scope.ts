/**
 * What a committed WSL move's desktop rewrite stores ask of a row: is it one of the moved
 * projects, and what are its id and path on the host. Ids keep their repo; only a UNC path of the
 * moved distro changes, through the same rewrite the manifest was built with.
 */
import { getRepoIdFromWorktreeId, splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import { wslMoveCutoverScope } from '#shared/wsl-move/wsl-move-cutover'
import {
  normalizeWorkspaceSessionKeyToWorkspaceId,
  parseWorkspaceKey
} from '#shared/workspace/identity/workspace-scope'
import { rewriteOrcadMigrationWorktreeId } from '../../migrating-orcad-catalog/path-rewrite/orcad-migration-path-rewrite'
import type { WslMoveDesktopRewriteContext } from './wsl-move-desktop-rewrite-stores'

export type WslMoveRewriteScope = {
  /** A worktree id, workspace key or host-qualified identity of a moved project. */
  inScope: (owner: string) => boolean
  repoInScope: (repoId: string) => boolean
  /** A project group the move copied to the host under its own id; the local one may stay too. */
  groupInScope: (groupId: string) => boolean
  /** Of a folder saved under several spellings, the one Orca lists. */
  isShownWorktree: (worktreeId: string) => boolean
  /** The host's id for a moved worktree id; anything else is returned unchanged. */
  worktreeId: (worktreeId: string) => string
  /** The host's path for an absolute UNC path of the moved distro; anything else unchanged. */
  path: (value: string) => string
  destinationHostId: WslMoveDesktopRewriteContext['destinationHostId']
}

export function wslMoveRewriteScope(context: WslMoveDesktopRewriteContext): WslMoveRewriteScope {
  const scope = wslMoveCutoverScope(context.cutover)
  const repoIds = new Set(scope.repoIds)
  const folderWorkspaceIds = new Set(scope.folderWorkspaceIds)
  const groupIds = new Set(
    context.cutover.manifest?.payload.projectGroups?.map((group) => group.id)
  )
  const driveFolders = new Set(context.cutover.driveFolders?.map(({ folder }) => folder))
  return {
    inScope: (owner) => {
      const parsed = parseWorkspaceKey(owner)
      if (parsed?.type === 'folder') {
        return folderWorkspaceIds.has(parsed.folderWorkspaceId)
      }
      const id = normalizeWorkspaceSessionKeyToWorkspaceId(owner)
      return folderWorkspaceIds.has(id) || repoIds.has(getRepoIdFromWorktreeId(id))
    },
    repoInScope: (repoId) => repoIds.has(repoId),
    groupInScope: (groupId) => groupIds.has(groupId),
    isShownWorktree: (worktreeId) => {
      const path = splitWorktreeIdForFilesystem(worktreeId)?.worktreePath
      return (
        path !== undefined && (driveFolders.has(path) || path.startsWith('\\\\wsl.localhost\\'))
      )
    },
    worktreeId: (worktreeId) => rewriteOrcadMigrationWorktreeId(worktreeId, context.rewritePath),
    path: (value) => context.rewritePath.path(value, 'absolute'),
    destinationHostId: context.destinationHostId
  }
}
