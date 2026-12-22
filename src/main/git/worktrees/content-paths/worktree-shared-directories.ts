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
  settled?: readonly string[] | null
  replacement?: Promise<readonly string[]>
}
const configuredByRepoPath = new Map<string, SharedDirectoryRead>()

function configuredSharedDirectories(
  repoPath: string,
  purpose: 'cached' | 'stage'
): Promise<readonly string[]> {
  const cached = configuredByRepoPath.get(repoPath)
  const now = Date.now()
  configuredByRepoPath.delete(repoPath)
  // Stage All uses the same settled exclusions as status, but never joins a stale pending read.
  if (cached && cached.expiresAt > now && (purpose === 'cached' || cached.settled)) {
    configuredByRepoPath.set(repoPath, cached)
    return cached.directories
  }
  const entry: SharedDirectoryRead = {
    expiresAt: now + CONFIGURED_SHARED_DIRECTORIES_CACHE_TTL_MS,
    directories: loadHooksAsync(repoPath).then((hooks) => {
      entry.settled = hooks ? (hooks.worktree?.sharedDirectories ?? []) : null
      return entry.replacement ?? entry.settled ?? []
    })
  }
  if (cached && cached.expiresAt > now && cached.settled === undefined) {
    // An overlapping status must show the exclusions used by Stage All.
    cached.replacement = entry.directories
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
  purpose: 'cached' | 'stage' | 'removal' = 'cached'
): Promise<string[]> {
  let configured: readonly string[]
  if (purpose === 'removal') {
    // An edit can revoke an exclusion, but must not make a link that status showed disposable.
    const cached = configuredByRepoPath.get(repo.path)
    const [visible, hooks] = await Promise.all([
      cached && cached.expiresAt > Date.now() ? cached.directories : null,
      loadHooksAsync(repo.path)
    ])
    const active = visible && new Set(visible)
    const current = hooks?.worktree?.sharedDirectories ?? []
    configured = active ? current.filter((path) => active.has(path)) : current
  } else {
    configured = await configuredSharedDirectories(repo.path, purpose)
  }
  return Array.from(new Set([...(repo.symlinkPaths ?? []), ...configured]))
}

/** Share only existing gitignored directories; failures return [] so sharing cannot block creation. */
export async function resolveWorktreeSharedDirectories(
  repoPath: string,
  options: GitRuntimeOptions = {}
): Promise<string[]> {
  try {
    const cached = configuredByRepoPath.get(repoPath)
    const { exists, hooks } = await readHooksFileAsync(repoPath, { includeEmpty: true })
    if (exists && !hooks) {
      return []
    }
    const configured = hooks?.worktree?.sharedDirectories ?? []
    // Publish even an empty list, without replacing a newer status or Stage All read.
    if (cached && configuredByRepoPath.get(repoPath) === cached) {
      const directories = Promise.resolve(configured)
      cached.replacement = directories
      configuredByRepoPath.set(repoPath, {
        directories,
        settled: configured,
        expiresAt: Date.now() + CONFIGURED_SHARED_DIRECTORIES_CACHE_TTL_MS
      })
    }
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
