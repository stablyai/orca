import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { getRepoExecutionHostId, isRepoOnCatalogHost } from '#shared/execution-host/execution-host'
import { getRepoKind, isFolderRepo } from '#shared/repository/repo-kind'
import type { Repo, RepoKind } from '#shared/repository/repo-types'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { assertWslUncPathRunning } from '../../wsl/filesystem/wsl-unc-access-gate'

/** The repo fields the ledger reads, for both the removed and the re-added project. */
export type LedgerRepo = Pick<
  Repo,
  'id' | 'path' | 'kind' | 'executionHostId' | 'connectionId' | 'folderUpgradeGitRootPath'
>

/** Where a removed project lived; a re-add at the same place may claim its chats. */
type RemovedProjectLocation = {
  repoId: string
  path: string
  kind: RepoKind
  executionHostId: string
}

/** What a removed project leaves behind so a later re-add of the same project can find its chats. */
export type RemovedProjectTombstone = RemovedProjectLocation & {
  /** Filesystem identity of `.git` (git) or the folder, read at removal. */
  identity: string
}

type PendingRemoval = { location: RemovedProjectLocation; settled: Promise<void> }

/** Removals whose teardown (or identity read) is still running. */
const pendingRemovals = new Set<PendingRemoval>()
/** Projects removed in this app session whose identity could be read, by removed repo id. */
const removedProjects = new Map<string, RemovedProjectTombstone>()

/** From before its row goes until its teardown ends, whether or not the row went. */
export function isProjectBeingRemoved(repoId: string): boolean {
  return [...pendingRemovals].some(({ location }) => location.repoId === repoId)
}

/** Same host, kind and path as the re-added project; identity is compared separately. */
export function isRemovedProjectAtRepoLocation(
  removed: RemovedProjectLocation,
  repo: LedgerRepo
): boolean {
  return (
    removed.kind === getRepoKind(repo) &&
    removed.executionHostId === getRepoExecutionHostId(repo) &&
    normalizeRuntimePathForComparison(removed.path) === normalizeRuntimePathForComparison(repo.path)
  )
}

/** At the re-added path, or renamed since. Without a birth time a reused inode looks the same, so only the path counts. */
export function isRemovedCopyOfProject(
  removed: RemovedProjectTombstone,
  repo: LedgerRepo,
  identity: string | null
): boolean {
  return (
    isRemovedProjectAtRepoLocation(removed, repo) ||
    (removed.identity === identity &&
      identity.split(':').length === 3 &&
      isRemovedProjectAtRepoLocation(removed, { ...repo, path: removed.path }))
  )
}

/** dev:ino plus birth time, so a recreated entry whose inode the filesystem reused (ext4, xfs) does not match. */
export async function readProjectIdentity(
  project: Pick<Repo, 'path' | 'kind'>
): Promise<string | null> {
  try {
    await assertWslUncPathRunning(project.path)
    const folder = isFolderRepo(project)
    const info = await stat(folder ? project.path : join(project.path, '.git'), { bigint: true })
    const usable = folder ? info.isDirectory() : info.isDirectory() || info.isFile()
    if (!usable || info.ino === 0n) {
      return null
    }
    const inode = `${info.dev}:${info.ino}`
    return info.birthtimeNs === 0n ? inode : `${inode}:${info.birthtimeNs}`
  } catch {
    return null
  }
}

/** Call before the project row is deleted; call the returned function once teardown has finished. */
export function beginProjectRemoval(repo: LedgerRepo): () => void {
  if (!isRepoOnCatalogHost(repo)) {
    return () => {}
  }
  const location: RemovedProjectLocation = {
    repoId: repo.id,
    path: repo.path,
    kind: getRepoKind(repo),
    executionHostId: getRepoExecutionHostId(repo)
  }
  const teardown = Promise.withResolvers<void>()
  const recorded = readProjectIdentity(location).then((identity) => {
    if (identity !== null) {
      removedProjects.set(location.repoId, { ...location, identity })
    }
  })
  const pending: PendingRemoval = {
    location,
    settled: Promise.all([teardown.promise, recorded]).then(() => {
      pendingRemovals.delete(pending)
    })
  }
  pendingRemovals.add(pending)
  return () => teardown.resolve()
}

/** Waits for matching removals to settle, so chats never move while teardown still closes them by the old id. */
export async function settledRemovedProjects(
  repo: LedgerRepo,
  identity: string | null = null
): Promise<RemovedProjectTombstone[]> {
  const matching = (): RemovedProjectTombstone[] =>
    [...removedProjects.values()].filter((tombstone) =>
      isRemovedCopyOfProject(tombstone, repo, identity)
    )
  await Promise.all(
    [...pendingRemovals]
      .filter((pending) => isRemovedProjectAtRepoLocation(pending.location, repo))
      .map((pending) => pending.settled)
  )
  const matchedIds = new Set(matching().map((tombstone) => tombstone.repoId))
  await Promise.all(
    [...pendingRemovals]
      .filter((pending) => matchedIds.has(pending.location.repoId))
      .map((pending) => pending.settled)
  )
  // A removal recorded during that wait may still be tearing down; its chats stay put.
  return matching().filter((tombstone) => matchedIds.has(tombstone.repoId))
}

/** Once a removed project's chats were moved, it cannot be claimed again by another re-add. */
export function forgetRemovedProject(repoId: string): void {
  removedProjects.delete(repoId)
}
