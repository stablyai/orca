/**
 * Starts converting UNC Windows-drive projects to their drive paths: check them, put their
 * terminals to sleep through the mover's pause (gate, then Sleep keeping each shell's folder),
 * journal the conversion and restart. The next startup rewrites everything before the window
 * opens (wsl-drive-unc-conversion-startup.ts); the woken panes reattach to their renamed sessions.
 */
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { getRepoMainWorktreeId } from '../../../shared/worktree/id'
import type {
  WslDriveUncConversionBlocker,
  WslDriveUncConversionRequest,
  WslDriveUncConversionResult,
  WslDriveUncWorktreeLink
} from '../../../shared/wsl-move/wsl-drive-unc-conversion-types'
import type { WslMoveRefusal } from '../../../shared/wsl-move/wsl-move-driver-types'
import type { WslMoveTerminalScope } from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-ports'
import { wslMoveRepoPaths } from '../../../shared/wsl-move/wsl-move-repo-folders'
import {
  listWslDriveUncConversionsForProfile,
  writeWslDriveUncConversion
} from './wsl-drive-unc-conversion-journal'
import { WorktreeLinksUnreadableError } from '../../git/worktrees/removal/worktree-prune-guard'
import { windowsGitAvailable } from './wsl-drive-project-windows-git'
import type { WslDriveProjectRepairDeps } from './wsl-drive-project-worktree-repair'
import { planWslDriveUncWorktreeLinks } from './wsl-drive-unc-worktree-links'
import { WslDriveUncKeyCollisionError } from './wsl-drive-unc-identity-rewrite'
import {
  collectWslDriveUncScope,
  isLocalFolderWorkspace,
  isLocalRepo,
  isOtherHostsRepoId,
  withNestedWslDriveUncProjects,
  wslDriveUncRefusedSplitBy
} from './wsl-drive-unc-project-scope'
import { wslUncDrivePathToWindows } from '../../../shared/file-access/wsl-paths'
import { errorMessage } from '../../../shared/errors/error-message'
import { rewriteWslDriveUncState, wslDriveUncRewriteRoots } from './wsl-drive-unc-state-rewrite'
import type { WindowsDriveMount } from './wsl-guest-drive-mountinfo'

export type WslDriveUncConversionRunDeps = Pick<
  WslDriveProjectRepairDeps,
  'runWindowsGit' | 'readWorktreeRecords' | 'checkFolder'
> & {
  userDataPath: string
  /** The active profile, which the restart's conversion rewrites. */
  profileId: string
  /** The distro's Windows-drive mounts; null when unreadable, which refuses every path. */
  readDriveMounts: (distro: string) => Promise<readonly WindowsDriveMount[] | null>
  /** The saved profile, flushed first: the dry run must see what the restart will rewrite. */
  readProfileState: () => Promise<PersistedState>
  pause: (scope: WslMoveTerminalScope) => Promise<{ panes: readonly unknown[] } | WslMoveRefusal>
  restart: () => void
  newMigrationId: () => string
  now: () => Date
}

export async function startWslDriveUncConversion(
  deps: WslDriveUncConversionRunDeps,
  request: WslDriveUncConversionRequest
): Promise<WslDriveUncConversionResult> {
  // A prepared conversion still owns its fence and restart; one past the profile commit only
  // finishes outside stores, so it must not block every later conversion if one keeps failing.
  const journals = listWslDriveUncConversionsForProfile(deps.userDataPath, deps.profileId)
  if (journals.some((journal) => journal.phase === 'prepared')) {
    return refused([{ kind: 'conversion-pending' }])
  }
  const state = await deps.readProfileState()
  const mounts = await deps.readDriveMounts(request.distro)
  if (!mounts) {
    return refused([{ kind: 'drive-mounts-unreadable' }])
  }
  const checked = checkScope(state, request, mounts)
  if ('blockers' in checked) {
    return refused(checked.blockers)
  }
  const { repoIds, folderWorkspaceIds } = checked
  let worktreeIds: Map<string, string>
  try {
    ;({ worktreeIds } = rewriteWslDriveUncState(state, {
      distro: request.distro,
      repoIds,
      folderWorkspaceIds
    }))
  } catch (error) {
    return refused([stateConflict(error)])
  }
  const repos = state.repos.filter((repo) => repoIds.includes(repo.id) && isLocalRepo(repo))
  const git = await windowsGitPlan(deps, repos, request.distro, mounts)
  if (git.blockers.length > 0) {
    return refused(git.blockers)
  }
  const linkedWorktrees = git.links.map((link) =>
    link.record.to.replace(/\/\.git$/, '').replace(/\//g, '\\')
  )
  // Consent covers only the list the user saw; a worktree added since asks again.
  if (linkedWorktrees.length > 0 && !samePaths(request.acceptWorktreeLinks, linkedWorktrees)) {
    return { outcome: 'confirm-worktree-links', paths: linkedWorktrees }
  }
  const workspaceKeys = [
    ...new Set([...worktreeIds.keys(), ...repos.map(getRepoMainWorktreeId)]),
    ...folderWorkspaceIds.map((id) => `folder:${id}`)
  ]
  const paused = await deps.pause({
    workspaceIds: workspaceKeys,
    workspaceKeys: new Set(workspaceKeys)
  })
  if ('outcome' in paused) {
    return paused.code === 'wsl_move_terminals_blocked'
      ? { outcome: 'terminals-blocked', blockers: paused.blockers ?? [] }
      : { outcome: 'pause-failed', detail: paused.detail ?? paused.code }
  }
  const migrationId = deps.newMigrationId()
  const at = deps.now().toISOString()
  writeWslDriveUncConversion(deps.userDataPath, {
    version: 1,
    migrationId,
    profileId: deps.profileId,
    distro: request.distro,
    repoIds,
    folderWorkspaceIds,
    rootPaths: [
      ...repos.flatMap(wslMoveRepoPaths),
      ...state.folderWorkspaces
        .filter(
          (folder) =>
            folderWorkspaceIds.includes(folder.id) && isLocalFolderWorkspace(state, folder)
        )
        .map((folder) => folder.folderPath)
    ],
    phase: 'prepared',
    // The panes slept since the dry run; the startup rewrite adds any id they introduced.
    worktreeIds: [...worktreeIds],
    worktreeLinks: git.links,
    rewrittenStores: [],
    createdAt: at,
    updatedAt: at
  })
  deps.restart()
  return { outcome: 'restarting', migrationId }
}

function checkScope(
  state: PersistedState,
  request: WslDriveUncConversionRequest,
  mounts: readonly WindowsDriveMount[]
):
  | { repoIds: string[]; folderWorkspaceIds: string[] }
  | { blockers: WslDriveUncConversionBlocker[] } {
  const scope = collectWslDriveUncScope(state, request.distro, mounts)
  const blockers: WslDriveUncConversionBlocker[] = []
  // A local repo off any distro drive path shares the project's runtime, so it splits the project.
  const splitBy: string[] = []
  const pick = (ids: readonly string[], allowed: readonly string[], repos: boolean): string[] =>
    ids.filter((id) => {
      if (allowed.includes(id)) {
        return true
      }
      const reason = scope.refused.find((entry) => entry.id === id)?.reason ?? 'not-in-scope'
      const local = repos && state.repos.some((repo) => repo.id === id && isLocalRepo(repo))
      if (reason === 'not-in-scope' && local) {
        splitBy.push(id)
      } else {
        blockers.push({ kind: 'not-convertible', id, reason })
      }
      return false
    })
  // Another host's repo of the project ignores this computer's runtime, so it is left as is.
  const requested = request.repoIds.filter((id) => !isOtherHostsRepoId(state.repos, id))
  const repoIds = pick(requested, scope.repoIds, true)
  const folderWorkspaceIds = pick(request.folderWorkspaceIds ?? [], scope.folderWorkspaceIds, false)
  if (splitBy.length > 0 && repoIds.length + folderWorkspaceIds.length > 0) {
    blockers.push({
      kind: 'state-conflict',
      detail: 'wsl_drive_unc_project_split',
      cause: 'project-split',
      repoIds: splitBy
    })
  } else {
    blockers.push(
      ...splitBy.map((id) => ({
        kind: 'not-convertible' as const,
        id,
        reason: 'not-in-scope' as const
      }))
    )
  }
  if (repoIds.length + folderWorkspaceIds.length === 0 && blockers.length === 0) {
    blockers.push({ kind: 'not-convertible', id: '', reason: 'not-in-scope' })
  }
  if (blockers.length > 0) {
    return { blockers }
  }
  const rewriteRoots = (project: { repoIds: string[]; folderWorkspaceIds: string[] }): string[] =>
    wslDriveUncRewriteRoots(state, { distro: request.distro, ...project })
  // Bare paths are re-keyed by folder, so a nested project's rows would move without its ids.
  const converting = withNestedWslDriveUncProjects(
    scope,
    request.distro,
    { repoIds, folderWorkspaceIds },
    rewriteRoots
  )
  const split = wslDriveUncRefusedSplitBy(state, scope, request.distro, converting, () =>
    rewriteRoots(converting)
  )
  return split.length > 0
    ? {
        blockers: split.map((id) => ({
          kind: 'not-convertible',
          id,
          reason: 'overlaps-refused-project'
        }))
      }
    : converting
}

/**
 * Windows Git runs in the drive path, which is the same folder the distro shows. WSL Git's
 * `/mnt/<x>` worktree links are planned for rewriting; only ones off a Windows drive refuse.
 */
async function windowsGitPlan(
  deps: Pick<WslDriveUncConversionRunDeps, 'runWindowsGit' | 'readWorktreeRecords' | 'checkFolder'>,
  repos: readonly PersistedState['repos'][number][],
  distro: string,
  mounts: readonly WindowsDriveMount[]
): Promise<{ blockers: WslDriveUncConversionBlocker[]; links: WslDriveUncWorktreeLink[] }> {
  const gitRepos = repos.flatMap((repo) => {
    const path = repo.kind === 'folder' ? null : wslUncDrivePathToWindows(repo.path, distro)
    return path ? [{ repoId: repo.id, path }] : []
  })
  if (gitRepos.length === 0) {
    return { blockers: [], links: [] }
  }
  if (!(await windowsGitAvailable(deps.runWindowsGit, gitRepos[0].path))) {
    return { blockers: [{ kind: 'windows-git-missing' }], links: [] }
  }
  const blockers: WslDriveUncConversionBlocker[] = []
  const links: WslDriveUncWorktreeLink[] = []
  for (const { repoId, path } of gitRepos) {
    try {
      const plan = await planWslDriveUncWorktreeLinks(deps, path, mounts)
      links.push(...plan.links)
      if (plan.blocked.length > 0) {
        blockers.push({
          kind: 'wsl-authored-worktrees',
          repoId,
          paths: plan.blocked.map((record) => record.path),
          records: plan.blocked
        })
      }
    } catch (error) {
      if (!(error instanceof WorktreeLinksUnreadableError)) {
        throw error
      }
      blockers.push({ kind: 'worktree-links-unreadable', repoId, path: error.adminPath })
    }
  }
  return { blockers, links }
}

function samePaths(accepted: string[] | undefined, planned: string[]): boolean {
  const seen = new Set(accepted)
  return accepted?.length === planned.length && planned.every((path) => seen.has(path))
}

function refused(blockers: WslDriveUncConversionBlocker[]): WslDriveUncConversionResult {
  return { outcome: 'refused', blockers }
}

function stateConflict(error: unknown): WslDriveUncConversionBlocker {
  const detail = errorMessage(error)
  if (error instanceof WslDriveUncKeyCollisionError) {
    return { kind: 'state-conflict', detail, cause: 'differing-saved-data', key: error.key }
  }
  return detail === 'wsl_drive_unc_project_split'
    ? { kind: 'state-conflict', detail, cause: 'project-split' }
    : { kind: 'state-conflict', detail }
}
