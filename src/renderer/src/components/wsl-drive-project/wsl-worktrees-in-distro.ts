/** Parts a project's WSL-linked worktrees: Repair is for those on a drive, a move for those in the distro. */
import { appStoreActions } from '@/store/actions'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { WslDriveProjectBlocker } from '#shared/wsl-move/wsl-drive-project-types'

// Only a guess where the distro mounts drives; a running distro gives the real answer.
export const looksInDistro = (path: string): boolean => !/^\/mnt\/[a-z](\/|$)/i.test(path)

/** Blockers without the worktrees `isInDistro` names. */
export function withoutWorktrees(
  blockers: readonly WslDriveProjectBlocker[],
  isInDistro: (path: string) => boolean
): WslDriveProjectBlocker[] {
  return blockers.flatMap((blocker): WslDriveProjectBlocker[] => {
    if (blocker.kind !== 'wsl-authored-worktrees') {
      return [blocker]
    }
    const paths = blocker.paths.filter((path) => !isInDistro(path))
    return paths.length > 0 ? [{ ...blocker, paths }] : []
  })
}

export type WorktreesInDistro = { repoId: string; paths: string[] }

export function worktreesInDistro(
  blockers: readonly WslDriveProjectBlocker[]
): WorktreesInDistro | null {
  const found = blockers.flatMap((blocker) => {
    const paths =
      blocker.kind === 'wsl-authored-worktrees' ? blocker.paths.filter(looksInDistro) : []
    return blocker.kind === 'wsl-authored-worktrees' && paths.length > 0
      ? [{ repoId: blocker.repoId, paths }]
      : []
  })
  return found.length > 0
    ? { repoId: found[0].repoId, paths: found.flatMap(({ paths }) => paths) }
    : null
}

export function openProjectRuntimeSettings(repoId: string): void {
  appStoreActions.openSettingsTarget({
    pane: 'repo',
    repoId,
    hostId: LOCAL_EXECUTION_HOST_ID,
    sectionId: 'hosts'
  })
  appStoreActions.openSettingsPage()
}
