import { stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { sharedLinkIdentity } from './worktree-symlink-detection'
import { checkIgnoredPaths } from '../../source-control/ignores/check-ignored-paths'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { loadHooksAsync, readHooksFileAsync } from '../../../workspace-hooks/hooks'
import type { Repo } from '../../../../shared/repository/repo-types'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'

const CONFIGURED_SHARED_DIRECTORIES_CACHE_TTL_MS = 30_000
const MAX_CONFIGURED_SHARED_DIRECTORIES_CACHE_ENTRIES = 512
const MAX_CHECKOUT_CACHE_ENTRIES = 1024
// Bound filesystem fan-out while overlapping independent probes.
const SHARED_DIRECTORY_STAT_CONCURRENCY = 8
type SharedDirectoryRead = {
  directories: Promise<readonly string[]>
  expiresAt: number
  settled?: readonly string[] | null
  removable?: readonly string[]
  created?: Set<string>
}
const configuredByRepoPath = new Map<string, SharedDirectoryRead>()
// A project can have many linked checkouts. Never let their local YAML evict removal evidence.
const configuredByCheckout = new Map<string, SharedDirectoryRead>()

export function getCheckoutSharedLinkPaths(
  path: string,
  purpose: 'cached' | 'stage'
): Promise<readonly string[]> {
  return configuredSharedDirectories(path, purpose, configuredByCheckout)
}

function configuredSharedDirectories(
  repoPath: string,
  purpose: 'cached' | 'stage',
  cache = configuredByRepoPath
): Promise<readonly string[]> {
  const cached = cache.get(repoPath)
  const now = Date.now()
  cache.delete(repoPath)
  // Stage All uses the same settled exclusions as status, but never joins a stale pending read.
  if (cached && cached.expiresAt > now && (purpose === 'cached' || cached.settled)) {
    cache.set(repoPath, cached)
    return cached.directories
  }
  // An unavailable read exposed all links. A pending reader follows its replacement.
  if (cached?.settled === null && cached.expiresAt > now) {
    cached.removable ??= []
  }
  const directories: Promise<readonly string[]> = loadHooksAsync(repoPath).then((hooks) => {
    // An overlapping status follows the latest Stage All or creation, even across both.
    if (entry.directories !== directories) {
      return entry.directories
    }
    entry.settled = hooks ? (hooks.worktree?.sharedDirectories ?? []) : null
    return entry.settled ?? []
  })
  const expiresAt = now + CONFIGURED_SHARED_DIRECTORIES_CACHE_TTL_MS
  const entry: SharedDirectoryRead =
    cached && cached.expiresAt > now
      ? Object.assign(cached, { directories, settled: undefined })
      : { directories, expiresAt }
  cache.set(repoPath, entry)
  const limit =
    cache === configuredByCheckout
      ? MAX_CHECKOUT_CACHE_ENTRIES
      : MAX_CONFIGURED_SHARED_DIRECTORIES_CACHE_ENTRIES
  if (cache.size > limit) {
    const oldest = cache.keys().next()
    if (!oldest.done) {
      cache.delete(oldest.value)
    }
  }
  return entry.directories
}

export async function noteSharedLinkCreated(repoPath: string, target: string): Promise<void> {
  const cached = configuredByRepoPath.get(repoPath)
  if (cached && cached.expiresAt > Date.now()) {
    const identity = await sharedLinkIdentity(target)
    if (identity) {
      cached.created ??= new Set()
      cached.created.add(identity)
    }
  }
}

export async function getWorktreeSharedLinkPathsAsync(
  repo: Pick<Repo, 'path' | 'symlinkPaths'>,
  purpose: 'cached' | 'stage' = 'cached'
): Promise<string[]> {
  const configured = await configuredSharedDirectories(repo.path, purpose)
  return Array.from(new Set([...(repo.symlinkPaths ?? []), ...configured]))
}

type RemovalLinks = {
  linkedPaths: string[]
  createdLinkIds: ReadonlyMap<string, string>
}

/** A config edit may revoke an exclusion, but must not make a visible link disposable. */
export async function getRemovalLinkPaths(
  repo: Pick<Repo, 'path' | 'symlinkPaths'>,
  worktreePath: string,
  force = false,
  config = loadHooksAsync(repo.path)
): Promise<RemovalLinks> {
  const createdLinkIds = new Map<string, string>()
  const cached = force ? undefined : configuredByRepoPath.get(repo.path)
  const visible = cached && cached.expiresAt > Date.now() ? cached.directories : null
  const current = (await config)?.worktree?.sharedDirectories ?? []
  // Allow another 250 ms after the fresh read. A stalled snapshot cannot authorize unlinking.
  const previous = visible && current.length ? await withTimeout(visible, 250, []) : null
  // A replacement that settles during removal is not evidence for that removal.
  const active = previous
    ? new Set(cached?.removable ?? (visible === cached?.directories ? previous : []))
    : null
  if (active && cached?.created) {
    const created = cached.created
    await mapWithConcurrency(current, SHARED_DIRECTORY_STAT_CONCURRENCY, async (name) => {
      if (!active.has(name)) {
        const identity = await sharedLinkIdentity(resolve(worktreePath, name))
        if (identity && created.has(identity)) {
          active.add(name)
          createdLinkIds.set(name, identity)
        }
      }
    })
  }
  const configured = active ? current.filter((name) => active.has(name)) : current
  return {
    linkedPaths: Array.from(new Set([...(repo.symlinkPaths ?? []), ...configured])),
    createdLinkIds
  }
}

/** Share only existing gitignored directories; failures return [] so sharing cannot block creation. */
export async function resolveWorktreeSharedDirectories(
  repoPath: string,
  options: GitRuntimeOptions = {}
): Promise<string[]> {
  try {
    const previous = configuredByRepoPath.get(repoPath)?.directories
    const { exists, hooks, offline } = await readHooksFileAsync(repoPath, { includeEmpty: true })
    if (offline || (exists && !hooks)) {
      return []
    }
    const configured = hooks?.worktree?.sharedDirectories ?? []
    // Publish even an empty list, without replacing a newer status or Stage All read.
    const cached = configuredByRepoPath.get(repoPath)
    if (cached && cached.directories === previous && cached.expiresAt > Date.now()) {
      // Re-adding a name can hide a link the user created while it was visible.
      if (cached.settled !== undefined) {
        const retained = new Set(configured)
        cached.removable = (cached.removable ?? cached.settled ?? []).filter((name) =>
          retained.has(name)
        )
      }
      cached.settled = configured
      cached.directories = Promise.resolve(configured)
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
