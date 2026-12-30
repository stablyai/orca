import {
  canonicalExecutionHostId,
  getRepoExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import type { Translate } from '../../i18n/mobile-i18n'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { MobileWorkspaceRepo } from '../creation/forms/new-worktree-modal-types'

/** A workspace a thread can start in. */
export type LauncherPlace = Pick<
  Worktree,
  'worktreeId' | 'displayName' | 'branch' | 'isMainWorktree'
>

const usedAt = (row: Worktree): number => (row.isActive ? Infinity : (row.lastActivityAt ?? 0))

/** The project's workspaces on its own computer, the one last used first; bots' and leaving ones are not offered. */
export function launcherPlaces(
  rows: readonly Worktree[],
  repo: MobileWorkspaceRepo | null
): Worktree[] {
  if (!repo) {
    return []
  }
  const repoHost = canonicalExecutionHostId(getRepoExecutionHostId(repo))
  return rows
    .filter(
      (row) =>
        row.repoId === repo.id &&
        typeof row.displayName === 'string' &&
        typeof row.branch === 'string' &&
        // Older hosts send no host id; their rows are all their own.
        (row.hostId == null ||
          (typeof row.hostId === 'string' && canonicalExecutionHostId(row.hostId) === repoHost)) &&
        !row.isArchived &&
        !row.removing &&
        !row.botHome &&
        !row.bot &&
        !row.botOwner
    )
    .sort((a, b) => usedAt(b) - usedAt(a) || Number(b.isMainWorktree) - Number(a.isMainWorktree))
}

export function launcherPlaceName(place: LauncherPlace, isGit: boolean, t: Translate): string {
  if (place.isMainWorktree) {
    return isGit
      ? t('newWorkspace.launcher.mainCheckout', 'Main checkout')
      : t('newWorkspace.launcher.projectFolder', 'Project folder')
  }
  return place.displayName.trim() || place.branch.replace(/^refs\/heads\//, '')
}

const slug = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '')

/** The branch, unless it only repeats the name: `me/fix-login` under "Fix login". */
export function launcherPlaceBranchDetail(place: LauncherPlace, name: string): string | undefined {
  const branch = launcherPlaceBranch(place)
  if (!branch) {
    return undefined
  }
  const own = slug(name)
  const repeats = slug(branch) === own || slug(branch.slice(branch.lastIndexOf('/') + 1)) === own
  return repeats ? undefined : branch
}

export function launcherPlaceBranch(place: LauncherPlace): string | undefined {
  return place.branch.replace(/^refs\/heads\//, '') || undefined
}
