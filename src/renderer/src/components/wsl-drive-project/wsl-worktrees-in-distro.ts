/** Parts a project's WSL-linked worktrees: Repair is for those on a drive, a move for those in the distro. */
import { appStoreActions } from '@/store/actions'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { wslUncPathSubject } from '#shared/file-access/wsl-paths'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { WslDriveProjectBlocker } from '#shared/wsl-move/wsl-drive-project-types'

const leftByRepair = new Set<string>()
const leftKey = (projectId: string, path: string): string => `${projectId}\n${path}`

/** Main found these inside the distro, whatever they look like; Repair must not be offered again. */
export function noteLeftByRepair(projectId: string, paths: readonly string[]): void {
  paths.forEach((path) => leftByRepair.add(leftKey(projectId, path)))
}

// Only a guess where the distro mounts drives; Repair and a running distro give the real answer.
export const looksInDistro =
  (projectId: string) =>
  (path: string): boolean =>
    !/^\/mnt\/[a-z](\/|$)/i.test(path) || leftByRepair.has(leftKey(projectId, path))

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

/**
 * For a project on WSL Git with workspaces in the distro: repairing the others on their own would
 * take them from the only Git Orca runs there, so they switch with the move.
 */
export const withoutRepair = (
  blockers: readonly WslDriveProjectBlocker[]
): WslDriveProjectBlocker[] => blockers.filter(({ kind }) => kind !== 'wsl-authored-worktrees')

export type WorktreesInDistro = { repoId: string; paths: string[] }

export function worktreesInDistro(
  projectId: string,
  blockers: readonly WslDriveProjectBlocker[]
): WorktreesInDistro | null {
  const found = blockers.flatMap((blocker) => {
    const paths =
      blocker.kind === 'wsl-authored-worktrees'
        ? blocker.paths.filter(looksInDistro(projectId))
        : []
    return blocker.kind === 'wsl-authored-worktrees' && paths.length > 0
      ? [{ repoId: blocker.repoId, paths }]
      : []
  })
  return found.length > 0
    ? { repoId: found[0].repoId, paths: found.flatMap(({ paths }) => paths) }
    : null
}

/** Whether Orca lists a workspace of these repos inside a distro. */
export const useHasWorkspaceInDistro = (repoIds: readonly string[]): boolean =>
  useAppStoreFields(['worktreesByRepo'], (state) =>
    repoIds.some((id) =>
      selectWorktreesByRepo(state)[id]?.some(({ path }) => wslUncPathSubject(path)?.drive === false)
    )
  )

export function openProjectRuntimeSettings(repoId: string): void {
  appStoreActions.openSettingsTarget({
    pane: 'repo',
    repoId,
    hostId: LOCAL_EXECUTION_HOST_ID,
    sectionId: 'hosts'
  })
  appStoreActions.openSettingsPage()
}
