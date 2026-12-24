/**
 * A workspace outside the distro keeps its Windows path in its id, but the host lists that folder
 * as `/mnt/…`: tabs carried over under the old id would never show there.
 */
import {
  wslMoveSourcePathToLinux,
  type WslMappedDrive
} from '../../../../shared/wsl-move/wsl-mapped-drive-paths'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { getPersistedWorktreeOwnerId } from '../../restoring-sessions/session-worktree-ownership'

export type WslMoveSessionTabs = Pick<
  WorkspaceSessionState,
  'unifiedTabs' | 'tabsByWorktree' | 'openFilesByWorktree' | 'browserTabsByWorktree'
>

/** Each repo's workspace folders outside the distro that hold a terminal, file or browser tab. */
export function wslMoveOutsideWorkspaces(
  session: WslMoveSessionTabs,
  distro: string,
  mappedDrives: readonly WslMappedDrive[]
): Map<string, string[]> {
  const outside = new Map<string, Set<string>>()
  const add = (key: string): void => {
    const worktreeId = getPersistedWorktreeOwnerId(key)
    const parsed = worktreeId ? splitWorktreeIdForFilesystem(worktreeId) : null
    if (
      !parsed?.worktreePath ||
      wslMoveSourcePathToLinux(parsed.worktreePath, distro, mappedDrives) !== null
    ) {
      return
    }
    const paths = outside.get(parsed.repoId) ?? new Set()
    outside.set(parsed.repoId, paths.add(parsed.worktreePath))
  }
  for (const [key, tabs] of Object.entries(session.unifiedTabs ?? {})) {
    // Chats stay on this computer in any move, and stay listed there.
    if (tabs.some((tab) => tab.contentType !== 'agent-session')) {
      add(key)
    }
  }
  for (const rows of [
    session.tabsByWorktree,
    session.openFilesByWorktree,
    session.browserTabsByWorktree
  ]) {
    for (const [key, tabs] of Object.entries(rows ?? {})) {
      if (tabs.length > 0) {
        add(key)
      }
    }
  }
  return new Map([...outside].map(([repoId, paths]) => [repoId, [...paths].sort()]))
}
