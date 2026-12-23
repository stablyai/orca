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
type SharedDirectoryRead = {
  directories: Promise<readonly string[]>
  expiresAt: number
  pending: boolean
}
const configuredByRepo = new Map<string, SharedDirectoryRead>()

function configuredDirectories(repoPath: string, purpose: 'read' | 'mutation') {
  const now = Date.now()
  const cached = configuredByRepo.get(repoPath)
  configuredByRepo.delete(repoPath)
  // Stage All and removal must not wait for an unfinished status read.
  if (cached && cached.expiresAt > now && (!cached.pending || purpose === 'read')) {
    configuredByRepo.set(repoPath, cached)
    return cached.directories
  }

  const entry: SharedDirectoryRead = {
    pending: true,
    expiresAt: now + CONFIGURED_SHARED_DIRECTORIES_CACHE_TTL_MS,
    directories: loadHooksAsync(repoPath).then(
      (hooks) => {
        entry.pending = false
        return hooks?.worktree?.sharedDirectories ?? []
      },
      (error: unknown) => {
        if (configuredByRepo.get(repoPath) === entry) {
          configuredByRepo.delete(repoPath)
        }
        throw error
      }
    )
  }
  configuredByRepo.set(repoPath, entry)
  if (configuredByRepo.size > MAX_CONFIGURED_SHARED_DIRECTORIES_CACHE_ENTRIES) {
    const oldest = configuredByRepo.keys().next()
    if (!oldest.done) {
      configuredByRepo.delete(oldest.value)
    }
  }
  return entry.directories
}

/** Configured link candidates; pair with findExistingWorktreeSymlinkPaths to preserve user-owned regular files. */
export async function getWorktreeSharedLinkPathsAsync(
  repo: Pick<Repo, 'path' | 'symlinkPaths'>,
  purpose: 'read' | 'mutation' = 'read'
): Promise<string[]> {
  const configured = await configuredDirectories(repo.path, purpose)
  return [...new Set([...(repo.symlinkPaths ?? []), ...configured])]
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
    return existing.filter((relativePath) => ignored.has(relativePath)).sort()
  } catch (error) {
    console.warn('[worktree-shared-directories] Failed to resolve shared directories:', error)
    return []
  }
}
