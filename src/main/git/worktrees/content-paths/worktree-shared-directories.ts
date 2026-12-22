import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { checkIgnoredPaths } from '../../source-control/ignores/check-ignored-paths'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { loadHooksAsync } from '../../../workspace-hooks/hooks'
import type { Repo } from '../../../../shared/repository/repo-types'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'

const CONFIGURED_SHARED_DIRECTORIES_CACHE_TTL_MS = 30_000
const MAX_CONFIGURED_SHARED_DIRECTORIES_CACHE_ENTRIES = 512
// Bound filesystem fan-out while overlapping independent probes.
const SHARED_DIRECTORY_STAT_CONCURRENCY = 8
const configuredByRepoPath = new Map<
  string,
  { directories: Promise<readonly string[]>; expiresAt: number }
>()

function configuredSharedDirectories(repoPath: string): Promise<readonly string[]> {
  const cached = configuredByRepoPath.get(repoPath)
  const now = Date.now()
  configuredByRepoPath.delete(repoPath)
  if (cached && cached.expiresAt > now) {
    configuredByRepoPath.set(repoPath, cached)
    return cached.directories
  }
  // Share the pending read as well as the parsed names. A late read cannot replace a newer entry.
  const directories = loadHooksAsync(repoPath).then(
    (hooks) => hooks?.worktree?.sharedDirectories ?? []
  )
  configuredByRepoPath.set(repoPath, {
    directories,
    expiresAt: now + CONFIGURED_SHARED_DIRECTORIES_CACHE_TTL_MS
  })
  if (configuredByRepoPath.size > MAX_CONFIGURED_SHARED_DIRECTORIES_CACHE_ENTRIES) {
    const oldest = configuredByRepoPath.keys().next()
    if (!oldest.done) {
      configuredByRepoPath.delete(oldest.value)
    }
  }
  return directories
}

/** Removal needs the configured names even when their targets have already gone away. */
export async function getWorktreeSharedLinkPathsAsync(
  repo: Pick<Repo, 'path' | 'symlinkPaths'>
): Promise<string[]> {
  return Array.from(
    new Set([...(repo.symlinkPaths ?? []), ...(await configuredSharedDirectories(repo.path))])
  )
}

/** Share only existing gitignored directories; failures return [] so sharing cannot block creation. */
export async function resolveWorktreeSharedDirectories(
  repoPath: string,
  options: GitRuntimeOptions = {}
): Promise<string[]> {
  try {
    const configured = (await loadHooksAsync(repoPath))?.worktree?.sharedDirectories ?? []
    if (configured.length === 0) {
      return []
    }

    // Preserve configured order for deterministic warnings while probing concurrently.
    const probes = await mapWithConcurrency(
      configured,
      SHARED_DIRECTORY_STAT_CONCURRENCY,
      async (relativePath) => {
        try {
          return {
            relativePath,
            exists: true,
            isDirectory: (await stat(join(repoPath, relativePath))).isDirectory()
          }
        } catch {
          return { relativePath, exists: false, isDirectory: false }
        }
      }
    )
    const existing: string[] = []
    for (const probe of probes) {
      if (!probe.exists) {
        continue
      }
      if (probe.isDirectory) {
        existing.push(probe.relativePath)
      } else {
        console.warn(
          `[worktree-shared-directories] Skipping "${probe.relativePath}": sharedDirectories entries must be directories`
        )
      }
    }
    if (existing.length === 0) {
      return []
    }

    const ignored = new Set(await checkIgnoredPaths(repoPath, existing, options))
    for (const relativePath of existing) {
      if (!ignored.has(relativePath)) {
        console.warn(
          `[worktree-shared-directories] Skipping "${relativePath}": only gitignored directories can be shared`
        )
      }
    }
    // Status and Stage All must recognize links created since the last cached read.
    if (ignored.size) {
      configuredByRepoPath.delete(repoPath)
    }
    return existing.filter((relativePath) => ignored.has(relativePath)).sort()
  } catch (error) {
    console.warn('[worktree-shared-directories] Failed to resolve shared directories:', error)
    return []
  }
}
