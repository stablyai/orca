/**
 * Moved workspaces with saved tabs or chats that Git no longer lists: the host lists what Git does,
 * so it doesn't show them. Asked once the move is over; an answer that doesn't come names nothing.
 */
import { posix } from 'node:path'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import { wslMoveSourcePathToLinux } from '#shared/wsl-move/wsl-mapped-drive-paths'
import { getPersistedWorktreeOwnerId } from '../../restoring-sessions/session-worktree-ownership'
import { isLocalWslMoveRow } from '../quiescence/wsl-move-scope-guard'
import type { WslMovePrepared } from './wsl-move-driver-plan'
import type { WslMoveDriverDeps } from './wsl-move-driver-ports'

const CHECK_TIMEOUT_MS = 5_000
const REPOS_AT_ONCE = 4

type MovedRepo = { root: string; workspaces: { linuxPath: string; name: string }[] }

/** Read before the pause: after the move this computer has neither the rows nor their tabs. */
export function unlistedWslMoveWorkspacesCheck(
  deps: Pick<WslMoveDriverDeps, 'readCatalog' | 'driveWorkspaces' | 'foldersPresent'>,
  { plan, exported, host }: Pick<WslMovePrepared, 'plan' | 'exported' | 'host'>
): () => Promise<string[]> {
  const { distro } = plan
  const ports = deps.driveWorkspaces
  let repos: MovedRepo[] = []
  try {
    repos = ports ? movedReposWithTabs(deps, { plan, exported }) : []
  } catch (error) {
    // Only a notice: it must never stop the move.
    console.warn('[wsl-move] Could not read which workspaces have tabs:', error)
  }
  const unlistedIn = async ({ root, workspaces }: MovedRepo) => {
    const guest = await ports?.guestWorktrees(distro, root, []).catch(() => null)
    const listed = new Set(guest?.worktrees.map(({ path }) => path))
    return guest ? workspaces.filter(({ linuxPath }) => !listed.has(linuxPath)) : []
  }
  const check = async (): Promise<string[]> => {
    const unlisted = (await mapWithConcurrency(repos, REPOS_AT_ONCE, unlistedIn)).flat()
    if (unlisted.length === 0) {
      return []
    }
    const paths = unlisted.map(({ linuxPath }) => linuxPath)
    const present = await deps.foldersPresent(host.environmentId, distro, paths)
    return unlisted.filter(({ linuxPath }) => present.has(linuxPath)).map(({ name }) => name)
  }
  return () =>
    withTimeout(
      check().catch(() => []),
      CHECK_TIMEOUT_MS,
      []
    )
}

function movedReposWithTabs(
  deps: Pick<WslMoveDriverDeps, 'readCatalog'>,
  { plan, exported }: Pick<WslMovePrepared, 'plan' | 'exported'>
): MovedRepo[] {
  const catalog = deps.readCatalog()
  // Only tabs of workspaces the sidebar would list: not one the user hid or removed from Orca.
  const withTabs = new Set(
    Object.values(catalog.savedTabs).flatMap((byWorkspace) =>
      Object.entries(byWorkspace ?? {}).flatMap(([key, tabs]) =>
        tabs.length > 0 ? [getPersistedWorktreeOwnerId(key)] : []
      )
    )
  )
  const nameById = new Map(
    exported.manifest.payload.dormantState?.worktreeMeta.map((row) => [
      row.worktreeId,
      row.meta.displayName
    ])
  )
  const toLinux = (path: string) => wslMoveSourcePathToLinux(path, plan.distro, plan.mappedDrives)
  const moving = new Set(plan.repoIds)
  const repos = catalog.repos.filter(
    (repo) => moving.has(repo.id) && isLocalWslMoveRow(repo) && !isFolderRepo(repo)
  )
  return repos.flatMap((repo): MovedRepo[] => {
    const root = toLinux(repo.path)
    if (!root) {
      return []
    }
    const workspaces = exported.worktrees.flatMap(({ sourceWorktreeId, destinationWorktreeId }) => {
      const source = splitWorktreeIdForFilesystem(sourceWorktreeId)
      const linuxPath =
        source?.repoId === repo.id && withTabs.has(sourceWorktreeId)
          ? toLinux(source.worktreePath)
          : null
      return linuxPath && linuxPath !== root
        ? [
            {
              linuxPath,
              name: nameById.get(destinationWorktreeId)?.trim() || posix.basename(linuxPath)
            }
          ]
        : []
    })
    return workspaces.length > 0 ? [{ root, workspaces }] : []
  })
}
