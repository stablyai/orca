/** Workspaces with open work in a folder outside the distro: the host has no such folder to show it. */
import type { OrcadMigrationCatalogPayload } from '../../../../shared/orcad-migration/orcad-migration-manifest'
import {
  wslMoveSourcePathToLinux,
  type WslMappedDrive
} from '../../../../shared/wsl-move/wsl-mapped-drive-paths'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { splitWorktreeId } from '../../../../shared/worktree/id'

type DormantSession = NonNullable<OrcadMigrationCatalogPayload['dormantState']>['workspaceSession']

const NAMED = 3

/** User-facing; empty when every workspace with tabs or chats sits inside the distro. */
export function wslMoveOutsideWorkspaceBlockers(
  session: DormantSession,
  distro: string,
  mappedDrives: readonly WslMappedDrive[] = []
): string[] {
  const outside = new Set<string>()
  for (const byWorkspace of [
    session?.unifiedTabs,
    session?.tabsByWorktree,
    session?.openFilesByWorktree,
    session?.browserTabsByWorktree
  ]) {
    for (const [key, tabs] of Object.entries(byWorkspace ?? {})) {
      const workspace = parseWorkspaceKey(key)
      const id = workspace?.type === 'worktree' ? workspace.worktreeId : key
      const path = workspace?.type === 'folder' ? undefined : splitWorktreeId(id)?.worktreePath
      if (
        tabs.length > 0 &&
        path &&
        wslMoveSourcePathToLinux(path, distro, mappedDrives) === null
      ) {
        outside.add(path)
      }
    }
  }
  const paths = [...outside].sort()
  const more = paths.length - NAMED
  return [
    ...paths
      .slice(0, NAMED)
      .map(
        (path) => `The workspace at ${path} is outside ${distro}, so its tabs and chats can't move.`
      ),
    ...(more > 0 ? [`${more} more workspaces with tabs or chats are outside ${distro}.`] : [])
  ]
}
