/**
 * Workspaces gone from the distro: their folder is missing, and Git no longer lists it. Only
 * a move that is too large leaves their saved rows on this computer. Whatever can't be read moves.
 */
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import { wslMoveSourcePathToLinux } from '#shared/wsl-move/wsl-mapped-drive-paths'
import type { WslMoveDriverDeps, WslMoveHost } from '../execution/wsl-move-driver-ports'
import { isLocalWslMoveRow } from '../quiescence/wsl-move-scope-guard'
import type { WslMovePlan } from './wsl-move-delta-plan'
import type { WslMoveDriveWorkspaces } from './wsl-move-drive-workspaces'

const REPOS_AT_ONCE = 4
// The move record reads back no list longer than this.
const MAX_UNMOVED_PATHS = 10_000

type Gone = { repoId: string; linuxPath: string; ids: string[] }

/** `driveWorkspaces` with the vanished ones added to those that stay; null when none has vanished. */
export async function withVanishedWslMoveWorkspacesStaying(
  deps: Pick<
    WslMoveDriverDeps,
    'readCatalog' | 'driveWorkspaces' | 'workspacesThatMustTravel' | 'foldersAbsent'
  >,
  plan: WslMovePlan,
  host: Pick<WslMoveHost, 'environmentId'>,
  driveWorkspaces: WslMoveDriveWorkspaces
): Promise<WslMoveDriveWorkspaces | null> {
  const { driveWorkspaces: ports, foldersAbsent } = deps
  const mustTravel = deps.workspacesThatMustTravel?.()
  if (!ports || !mustTravel || !foldersAbsent) {
    return null
  }
  const moving = new Set(plan.repoIds)
  const catalog = deps.readCatalog()
  const movingRepos = catalog.repos.filter((repo) => moving.has(repo.id) && isLocalWslMoveRow(repo))
  const repos = movingRepos.filter((repo) => !isFolderRepo(repo))
  const toLinux = (path: string): string | null =>
    wslMoveSourcePathToLinux(path, plan.distro, plan.mappedDrives)
  const savedIds = Map.groupBy(
    new Set(ports.savedWorktreeIds()),
    (id) => splitWorktreeIdForFilesystem(id)?.repoId
  )
  const unlisted = await mapWithConcurrency(repos, REPOS_AT_ONCE, async (repo): Promise<Gone[]> => {
    const root = toLinux(repo.path)
    const byFolder = Map.groupBy(savedIds.get(repo.id) ?? [], (id) =>
      toLinux(splitWorktreeIdForFilesystem(id)?.worktreePath ?? '')
    )
    // One folder saved under several spellings stays or moves whole.
    const candidates = [...byFolder].flatMap(([linuxPath, ids]) =>
      linuxPath && linuxPath !== root && !/[\r\n]/.test(linuxPath) && !ids.some(mustTravel)
        ? [{ repoId: repo.id, linuxPath, ids }]
        : []
    )
    const guest =
      root && candidates.length > 0
        ? await ports.guestWorktrees(plan.distro, root, []).catch(() => null)
        : null
    if (!guest) {
      return []
    }
    // Also one Git lists as missing: its worktree can be on a disk that isn't mounted now.
    const listed = new Set(guest.worktrees.map((row) => row.path))
    return candidates.filter(({ linuxPath }) => !listed.has(linuxPath))
  })
  const asked = unlisted.flat()
  if (asked.length === 0) {
    return null
  }
  const absent = await foldersAbsent(
    host.environmentId,
    plan.distro,
    asked.map(({ linuxPath }) => linuxPath)
  ).catch(() => null)
  // Asked again: text can have been typed there during the waits.
  const mustTravelNow = deps.workspacesThatMustTravel?.()
  const missing = asked.filter(
    ({ linuxPath, ids }) => absent?.has(linuxPath) && mustTravelNow && !ids.some(mustTravelNow)
  )
  // The move names what stays by path alone, so a path anything else moving uses must travel.
  const movingFolders = new Set(plan.folderWorkspaceIds)
  const keyOf = (repoId: string | undefined, linuxPath: string | null) => `${repoId}\0${linuxPath}`
  const missingKeys = new Set(missing.map((row) => keyOf(row.repoId, row.linuxPath)))
  const used = new Set([
    ...movingRepos.map((repo) => toLinux(repo.path)),
    ...catalog.folderWorkspaces
      .filter((folder) => movingFolders.has(folder.id))
      .map((folder) => toLinux(folder.folderPath)),
    ...plan.repoIds.flatMap((repoId) =>
      (savedIds.get(repoId) ?? [])
        .map((id) => toLinux(splitWorktreeIdForFilesystem(id)?.worktreePath ?? ''))
        .filter((path) => !missingKeys.has(keyOf(repoId, path)))
    )
  ])
  const gone = missing.filter(({ linuxPath }) => !used.has(linuxPath))
  const count = gone.flatMap(({ ids }) => ids).length
  if (gone.length === 0 || count + (plan.unmovedPaths?.length ?? 0) > MAX_UNMOVED_PATHS) {
    return null
  }
  const staying = new Map(driveWorkspaces)
  for (const [repoId, rows] of Map.groupBy(gone, (row) => row.repoId)) {
    const project = staying.get(repoId) ?? { driveFolders: [], unmovedPaths: [], settledPaths: [] }
    if ('unmovedPaths' in project) {
      staying.set(repoId, {
        ...project,
        unmovedPaths: [...project.unmovedPaths, ...rows.flatMap(({ ids }) => ids.flatMap(pathOf))]
      })
    }
  }
  return staying
}

function pathOf(worktreeId: string): string[] {
  const path = splitWorktreeIdForFilesystem(worktreeId)?.worktreePath
  return path ? [path] : []
}
