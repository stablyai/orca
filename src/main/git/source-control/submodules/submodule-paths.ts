import { access } from 'node:fs/promises'
import * as path from 'node:path'
import { InFlightPromiseDedupe } from '../../../../shared/concurrency/in-flight-promise-dedupe'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'

import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { gitOptionalLocksDisabledEnv } from '../../command-runner/git-environment/git-process-env'
import { gitRuntimeOptionsKey } from '../git-runtime-options-cache-key'
import { iterateNulDelimitedFields } from '../../../../shared/git/commands/nul-delimited-fields'
import { bulkPathspecCommands, gitReportedPath } from '../git-pathspec'

const SUBMODULE_PATHS_CACHE_TTL_MS = 5_000
export const MAX_SUBMODULE_PATHS_CACHE_ENTRIES = 512
type SubmodulePathsCacheEntry = { paths: string[]; expiresAt: number }
const submodulePathsCache = new Map<string, SubmodulePathsCacheEntry>()
const submodulePathsInFlight = new InFlightPromiseDedupe<string[]>()
let submodulePathsCacheGeneration = 0

export function clearSubmodulePathsCache(): void {
  submodulePathsCache.clear()
  submodulePathsInFlight.clear()
  // Prevent pre-mutation reads from repopulating this cache.
  submodulePathsCacheGeneration += 1
}

function getSubmodulePathsCacheKey(worktreePath: string, options: GitRuntimeOptions): string {
  // Identical paths can name different filesystems across WSL distros.
  return [worktreePath, ...gitRuntimeOptionsKey(options)].join('\0')
}

function pruneExpiredSubmodulePathsCache(now: number): void {
  for (const [cacheKey, entry] of submodulePathsCache) {
    if (entry.expiresAt <= now) {
      submodulePathsCache.delete(cacheKey)
    }
  }
}

function trimSubmodulePathsCache(): void {
  while (submodulePathsCache.size > MAX_SUBMODULE_PATHS_CACHE_ENTRIES) {
    const oldestKey = submodulePathsCache.keys().next().value
    if (oldestKey === undefined) {
      break
    }
    submodulePathsCache.delete(oldestKey)
  }
}

function getCachedSubmodulePaths(cacheKey: string, now: number): string[] | null {
  const cached = submodulePathsCache.get(cacheKey)
  if (!cached) {
    return null
  }
  if (cached.expiresAt <= now) {
    submodulePathsCache.delete(cacheKey)
    return null
  }
  submodulePathsCache.delete(cacheKey)
  submodulePathsCache.set(cacheKey, cached)
  return cached.paths
}

function rememberSubmodulePaths(cacheKey: string, paths: string[], now: number): void {
  submodulePathsCache.delete(cacheKey)
  submodulePathsCache.set(cacheKey, { paths, expiresAt: now + SUBMODULE_PATHS_CACHE_TTL_MS })
  trimSubmodulePathsCache()
}

/** Reject submodule paths that escape the parent worktree. */
export function resolveSubmoduleWorktreePath(worktreePath: string, submodulePath: string): string {
  if (!submodulePath || submodulePath.includes('\0') || path.isAbsolute(submodulePath)) {
    throw new Error('Access denied: invalid submodule path')
  }
  const resolved = path.resolve(worktreePath, submodulePath)
  const rel = path.relative(worktreePath, resolved)
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error('Access denied: submodule path escapes the selected worktree')
  }
  return resolved
}

/** Read .gitmodules with a short cache to avoid scanning every index entry. */
export async function listSubmodulePaths(
  worktreePath: string,
  options: GitRuntimeOptions = {}
): Promise<string[]> {
  const now = Date.now()
  const cacheKey = getSubmodulePathsCacheKey(worktreePath, options)
  const cached = getCachedSubmodulePaths(cacheKey, now)
  if (cached) {
    return cached
  }
  return submodulePathsInFlight.run(cacheKey, async () => {
    const again = getCachedSubmodulePaths(cacheKey, Date.now())
    if (again) {
      return again
    }
    // Prune on misses to bound removed-worktree entries while keeping hits O(1).
    pruneExpiredSubmodulePathsCache(Date.now())
    const cacheGeneration = submodulePathsCacheGeneration
    let paths: string[] = []
    const hostWorktreePath = resolveWorktreeHostPath(worktreePath, options)
    let missingGitmodules = false
    if (hostWorktreePath) {
      try {
        await access(path.join(hostWorktreePath, '.gitmodules'))
      } catch (error) {
        if (
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          (error.code === 'ENOENT' || error.code === 'ENOTDIR')
        ) {
          missingGitmodules = true
        }
      }
    }
    if (!missingGitmodules) {
      try {
        const { stdout } = await gitExecFileAsync(
          ['config', '-z', '--file', '.gitmodules', '--get-regexp', '^submodule\\..*\\.path$'],
          {
            ...gitOptionsForWorktree(worktreePath, options),
            env: gitOptionalLocksDisabledEnv()
          }
        )
        for (const record of iterateNulDelimitedFields(stdout)) {
          const separator = record.indexOf('\n')
          if (separator === -1) {
            continue
          }
          const submodulePath = record.slice(separator + 1).replace(/\/+$/, '')
          if (submodulePath) {
            paths.push(submodulePath)
          }
        }
      } catch {
        paths = []
      }
    }
    if (cacheGeneration === submodulePathsCacheGeneration) {
      rememberSubmodulePaths(cacheKey, paths, Date.now())
    }
    return paths
  })
}

// The trailing `*` matches the directory's own entry (and same-level names), never its subtree.
function directoryEntryPathspec(directory: string): string {
  return `:(glob)${directory.replace(/[*?[\\]/g, '\\$&')}*`
}

/** Drop paths under an indexed gitlink: Git refuses them as pathspecs, and they are the submodule's. */
export async function withoutPathsInsideSubmodules(
  worktreePath: string,
  relativePaths: readonly string[],
  options: GitRuntimeOptions = {}
): Promise<string[]> {
  const gitPaths = relativePaths.map((relativePath) =>
    gitReportedPath(relativePath, worktreePath, options).replace(/\/+$/, '')
  )
  const parentDirectories = new Set<string>()
  for (const gitPath of gitPaths) {
    for (let slash = gitPath.indexOf('/'); slash > 0; slash = gitPath.indexOf('/', slash + 1)) {
      parentDirectories.add(gitPath.slice(0, slash))
    }
  }
  if (parentDirectories.size === 0) {
    return [...relativePaths]
  }
  const gitlinks: string[] = []
  for (const args of bulkPathspecCommands(
    ['ls-files', '--stage', '-z', '--'],
    [...parentDirectories],
    worktreePath,
    options,
    directoryEntryPathspec
  )) {
    const { stdout } = await gitExecFileAsync(args, {
      ...gitOptionsForWorktree(worktreePath, options),
      env: gitOptionalLocksDisabledEnv()
    })
    for (const record of iterateNulDelimitedFields(stdout)) {
      const entryPath = record.slice(record.indexOf('\t') + 1)
      if (record.startsWith('160000 ') && parentDirectories.has(entryPath)) {
        gitlinks.push(entryPath)
      }
    }
  }
  return gitlinks.length === 0
    ? [...relativePaths]
    : relativePaths.filter(
        (_, index) => !gitlinks.some((gitlink) => gitPaths[index].startsWith(`${gitlink}/`))
      )
}

export function findContainingSubmodule(submodulePaths: string[], filePath: string): string | null {
  const normalized = filePath.replace(/\\/g, '/').replace(/\/+$/, '')
  let best: string | null = null
  for (const sub of submodulePaths) {
    if (normalized === sub || normalized.startsWith(`${sub}/`)) {
      if (!best || sub.length > best.length) {
        best = sub
      }
    }
  }
  return best
}
