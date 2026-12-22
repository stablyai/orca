import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { checkIgnoredPaths } from '../../source-control/ignores/check-ignored-paths'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { loadHooksAsync, readHooksFileAsync } from '../../../workspace-hooks/hooks'
import type { Repo } from '../../../../shared/repository/repo-types'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'

const CONFIGURED_SHARED_DIRECTORIES_CACHE_TTL_MS = 30_000
const MAX_CONFIGURED_SHARED_DIRECTORIES_CACHE_ENTRIES = 512
// Bound filesystem fan-out while overlapping independent probes.
const SHARED_DIRECTORY_STAT_CONCURRENCY = 8
type SharedDirectoryRead = {
  directories: Promise<readonly string[]>
  expiresAt: number
  settled?: { names: readonly string[]; expiresAt: number }
}
const configuredByRepoPath = new Map<string, SharedDirectoryRead>()

function configuredSharedDirectories(
  repoPath: string,
  freshness: 'cached' | 'fresh'
): Promise<readonly string[]> {
  const cached = configuredByRepoPath.get(repoPath)
  const now = Date.now()
  configuredByRepoPath.delete(repoPath)
  // Stage All must check for edits made after a pending status read started.
  const warm = cached && cached.expiresAt > now ? cached : undefined
  if (warm && freshness === 'cached') {
    configuredByRepoPath.set(repoPath, warm)
    return warm.directories
  }
  // Share the pending read as well as the parsed names. A late read cannot replace a newer entry.
  const entry: SharedDirectoryRead = {
    expiresAt: now + CONFIGURED_SHARED_DIRECTORIES_CACHE_TTL_MS,
    settled: warm?.settled,
    directories: readHooksFileAsync(repoPath).then(({ exists, hooks }) => {
      // A failed fresh read may use only names already known when it started.
      if (exists && !hooks && entry.settled && entry.settled.expiresAt > Date.now()) {
        entry.expiresAt = entry.settled.expiresAt
        return entry.settled.names
      }
      const names = hooks?.worktree?.sharedDirectories ?? []
      entry.settled = hooks ? { names, expiresAt: entry.expiresAt } : undefined
      return names
    })
  }
  configuredByRepoPath.set(repoPath, entry)
  if (configuredByRepoPath.size > MAX_CONFIGURED_SHARED_DIRECTORIES_CACHE_ENTRIES) {
    const oldest = configuredByRepoPath.keys().next()
    if (!oldest.done) {
      configuredByRepoPath.delete(oldest.value)
    }
  }
  return entry.directories
}

/** Removal needs the configured names even when their targets have already gone away. */
export async function getWorktreeSharedLinkPathsAsync(
  repo: Pick<Repo, 'path' | 'symlinkPaths'>,
  freshness: 'cached' | 'fresh' | 'removal' = 'cached'
): Promise<string[]> {
  // Stale exclusions must never authorize unlinking a user-owned symlink.
  const configured =
    freshness === 'removal'
      ? ((await loadHooksAsync(repo.path))?.worktree?.sharedDirectories ?? [])
      : await configuredSharedDirectories(repo.path, freshness)
  return Array.from(new Set([...(repo.symlinkPaths ?? []), ...configured]))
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
    // Creation may have read newer configuration than the cache holds.
    if (ignored.size) {
      configuredByRepoPath.delete(repoPath)
    }
    return existing.filter((relativePath) => ignored.has(relativePath)).sort()
  } catch (error) {
    console.warn('[worktree-shared-directories] Failed to resolve shared directories:', error)
    return []
  }
}
