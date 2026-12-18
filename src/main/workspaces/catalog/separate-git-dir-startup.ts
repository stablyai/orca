import { lstat, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises'
import { join, normalize } from 'node:path'
import type { Repo } from '../../../shared/repository/repo-types'
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import { isGitRepoKind } from '../../../shared/repository/repo-kind'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import { isMissingGitAdminEntry } from '../../../shared/git/metadata/git-common-directory'
import { resolveGitMetadataPath } from '../../../shared/git/metadata/git-metadata-path'
import { parseGitdirMarkerPayload } from '../../../shared/git/metadata/gitdir-marker-payload'
import { isWslBackedPath } from '../../wsl/filesystem/wsl-mapped-drive-last-known'
import {
  areWorktreePathsEqual,
  gitListingDrivePathSpelling,
  stripNestedDotGitSegment
} from '../../git/worktrees/catalog/worktree-path-comparison'
import { getHistoryRoot, listWslHistoryRootsAsync } from '../../pty/history/terminal-history-paths'
import { hashWorktreeId } from '../../pty/history/terminal-history-id'
import { stillNamesRegisteredCheckoutAsync } from './folder-upgrade-worktree-path'
import {
  adoptSeparateGitDirMainWorktreePair,
  hasForeignWorktreeIdForRepo,
  type SeparateGitDirAdoptStore
} from './separate-git-dir-worktree-meta'

type StartupStore = SeparateGitDirAdoptStore & {
  getRepos: () => Repo[]
}

const STARTUP_PROBE_CONCURRENCY = 8
const STARTUP_PROBE_TIMEOUT_MS = 750

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false
  )

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), timeoutMs)
        timer.unref?.()
      })
    ])
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }
}

async function hasCommonDirMarker(gitDirPath: string): Promise<boolean> {
  try {
    return (await readFile(join(gitDirPath, 'commondir'), 'utf8')).trim().length > 0
  } catch (error) {
    return !isMissingGitAdminEntry(error)
  }
}

async function resolveCheckoutPathForRepo(repo: Repo, realCheckout: string): Promise<string> {
  const gitRoot = repo.folderUpgradeGitRootPath
  if (
    typeof gitRoot === 'string' &&
    gitRoot &&
    (await stillNamesRegisteredCheckoutAsync(repo, gitRoot))
  ) {
    return repo.path
  }
  if (process.platform === 'win32') {
    const repoLink = await lstat(repo.path).catch(() => null)
    // Git for Windows keeps NTFS junctions un-resolved in `--show-toplevel`.
    if (repoLink?.isSymbolicLink()) {
      return gitListingDrivePathSpelling(normalize(repo.path))
    }
  }
  return gitListingDrivePathSpelling(realCheckout)
}

async function resolveSeparateGitDirLegacyPair(
  repo: Repo
): Promise<{ legacyStorePath: string; checkoutPath: string } | null> {
  const dotGit = join(repo.path, '.git')
  const dotGitStat = await lstat(dotGit).catch(() => null)
  // Ordinary repos have a regular `.git` directory: exit after one lstat with no reads or Git spawns.
  if (!dotGitStat || (dotGitStat.isDirectory() && !dotGitStat.isSymbolicLink())) {
    return null
  }
  const realCheckout = await realpath(repo.path).catch(() => repo.path)
  let commonDir: string | null = null
  if (dotGitStat.isSymbolicLink()) {
    const target = await realpath(dotGit).catch(() => null)
    const targetStat = target ? await stat(target).catch(() => null) : null
    if (!target || !targetStat?.isDirectory()) {
      return null
    }
    commonDir = target
  } else if (dotGitStat.isFile()) {
    const content = await readFile(dotGit, 'utf8').catch(() => '')
    const pointer = parseGitdirMarkerPayload(content)
    if (!pointer) {
      return null
    }
    const resolvedGitDir = resolveGitMetadataPath(realCheckout, pointer)
    // Linked worktrees carry a `commondir` marker; separate-git-dir primary stores do not.
    if (!resolvedGitDir || (await hasCommonDirMarker(resolvedGitDir))) {
      return null
    }
    commonDir = await realpath(resolvedGitDir).catch(() => resolvedGitDir)
  }
  if (!commonDir) {
    return null
  }
  const legacyStorePath = stripNestedDotGitSegment(commonDir)
  if (!legacyStorePath || areWorktreePathsEqual(legacyStorePath, realCheckout)) {
    return null
  }
  const checkoutPath = await resolveCheckoutPathForRepo(repo, realCheckout)
  return { legacyStorePath, checkoutPath }
}

async function moveShellHistory(root: string, oldId: string, newId: string): Promise<void> {
  const from = join(root, hashWorktreeId(oldId))
  const to = join(root, hashWorktreeId(newId))
  if (!(await exists(from)) || (await exists(to))) {
    return
  }
  await rename(from, to)
  const metaPath = join(to, 'meta.json')
  const meta: unknown = await readFile(metaPath, 'utf8').then(JSON.parse, () => null)
  if (meta && typeof meta === 'object' && 'worktreeId' in meta && meta.worktreeId === oldId) {
    await writeFile(metaPath, JSON.stringify({ ...meta, worktreeId: newId }), { mode: 0o600 })
  }
}

/**
 * Re-key saved `repoId::<store>` state for `--separate-git-dir <store>/.git` repos to
 * `repoId::<checkout>` after WSL drive classification and before renderer hydration.
 */
export async function rekeySeparateGitDirWorktreesAtStartup(
  store: StartupStore,
  shellHistoryRoots: () => Promise<readonly string[]> = async () => [
    getHistoryRoot(),
    ...(await listWslHistoryRootsAsync())
  ],
  probeTimeoutMs = STARTUP_PROBE_TIMEOUT_MS
): Promise<ReadonlyMap<string, string>> {
  const moved = new Map<string, string>()
  try {
    if (!store.adoptWorktreeIdentity) {
      return moved
    }
    const candidates = store
      .getRepos()
      .filter(
        (repo) =>
          isGitRepoKind(repo) &&
          getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
          !isWslBackedPath(repo.path) &&
          hasForeignWorktreeIdForRepo(store, repo)
      )
    if (candidates.length === 0) {
      return moved
    }
    const pairs = await mapWithConcurrency(candidates, STARTUP_PROBE_CONCURRENCY, async (repo) => ({
      repo,
      pair: await withTimeout(resolveSeparateGitDirLegacyPair(repo), probeTimeoutMs, null)
    }))
    for (const { repo, pair } of pairs) {
      if (!pair) {
        continue
      }
      adoptSeparateGitDirMainWorktreePair(
        store,
        repo,
        pair.legacyStorePath,
        pair.checkoutPath,
        moved
      )
    }
  } catch (error) {
    // Launch must never fail on this: listing-time adoption still re-keys later.
    console.error('[worktrees] separate-git-dir startup re-key failed:', error)
    return moved
  }
  if (moved.size === 0) {
    return moved
  }
  for (const root of await shellHistoryRoots()) {
    for (const [oldId, newId] of moved) {
      try {
        await moveShellHistory(root, oldId, newId)
      } catch (error) {
        console.warn('[worktrees] could not move shell history for a re-keyed worktree:', error)
      }
    }
  }
  return moved
}
