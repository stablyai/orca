import { access } from 'node:fs/promises'
import * as path from 'node:path'
import { InFlightPromiseDedupe } from '#shared/concurrency/in-flight-promise-dedupe'
import { wslDistroForCommand } from '#shared/file-access/wsl-paths'
import { resolveWorktreeHostPath } from '#shared/git/metadata/git-metadata-path'

import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { isQuietGitControlFlowExit } from '../../command-runner/host-routing/git-command-resolution'
import { routeLocalGitOptions } from '../../command-runner/host-routing/local-git-runtime-route'
import { gitRuntimeOptionsKey } from '../git-runtime-options-cache-key'
import { iterateNulDelimitedFields } from '#shared/git/commands/nul-delimited-fields'
import { bulkPathspecCommands, gitReportedPath } from '../git-pathspec'

const SUBMODULE_PATHS_CACHE_TTL_MS = 5_000
const MAX_SUBMODULE_PATHS_CACHE_ENTRIES = 512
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

const WIN32_UNC_PATH_RE = /^[\\/]{2}/
const GITMODULES_ACCESS_DEADLINE_MS = 2_000

function isMissingGitmodulesFast(filePath: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false
    const finish = (missing: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      resolve(missing)
    }
    const timer = setTimeout(() => finish(false), GITMODULES_ACCESS_DEADLINE_MS)
    timer.unref?.()
    void access(filePath).then(
      () => finish(false),
      (error: unknown) => {
        const code =
          typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
        finish(code === 'ENOENT' || code === 'ENOTDIR')
      }
    )
  })
}

function isGitConfigNoMatchError(error: unknown): boolean {
  if (!isQuietGitControlFlowExit(error)) {
    return false
  }
  if (typeof error !== 'object' || error === null) {
    return false
  }
  const killed = 'killed' in error ? error.killed : undefined
  const signal = 'signal' in error ? error.signal : undefined
  const name = 'name' in error ? error.name : undefined
  return !killed && !signal && name !== 'AbortError'
}

function raceWithAbortFallback<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
  fallback: T
): Promise<T> {
  if (!signal) {
    return promise
  }
  if (signal.aborted) {
    return Promise.resolve(fallback)
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => resolve(fallback)
    signal.addEventListener('abort', onAbort, { once: true })
    void promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

/** Read .gitmodules with a short cache to avoid scanning every index entry. */
export async function listSubmodulePaths(
  worktreePath: string,
  options: GitRuntimeOptions = {}
): Promise<string[]> {
  if (options.signal?.aborted) {
    return []
  }
  const now = Date.now()
  const cacheKey = getSubmodulePathsCacheKey(worktreePath, options)
  const cached = getCachedSubmodulePaths(cacheKey, now)
  if (cached) {
    return cached
  }
  // Keep interactive and background probes separate; strip caller signal so one abort never cancels peers.
  const { signal, ...sharedOptions } = options
  const inFlightKey = `${cacheKey}\0${sharedOptions.admissionTier ?? ''}`
  const sharedRead = submodulePathsInFlight.run(inFlightKey, async () => {
    const again = getCachedSubmodulePaths(cacheKey, Date.now())
    if (again) {
      return again
    }
    // Prune on misses to bound removed-worktree entries while keeping hits O(1).
    pruneExpiredSubmodulePathsCache(Date.now())
    const cacheGeneration = submodulePathsCacheGeneration
    let paths: string[] = []
    let shouldCache = false
    const routed = routeLocalGitOptions(gitOptionsForWorktree(worktreePath, sharedOptions))
    const usesWsl = Boolean(routed.wslDistro || wslDistroForCommand(worktreePath))
    const hostWorktreePath = usesWsl ? null : resolveWorktreeHostPath(worktreePath, sharedOptions)
    let missingGitmodules = false
    // Never probe Win32 UNC/9P paths with host fs.access(): it can falsely report ENOENT, hang, or wake stopped WSL distros.
    if (hostWorktreePath && !WIN32_UNC_PATH_RE.test(hostWorktreePath)) {
      missingGitmodules = await isMissingGitmodulesFast(path.join(hostWorktreePath, '.gitmodules'))
    }
    if (missingGitmodules) {
      shouldCache = true
    } else {
      try {
        const { stdout } = await gitExecFileAsync(
          ['config', '-z', '--file', '.gitmodules', '--get-regexp', '^submodule\\..*\\.path$'],
          gitOptionsForWorktree(worktreePath, sharedOptions)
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
        // Only treat `.gitmodules` entries backed by an actual 160000 gitlink in the index as submodules.
        if (paths.length > 0) {
          const { stdout: stageStdout } = await gitExecFileAsync(
            ['ls-files', '--stage', '-z', '--', ...paths.map((entry) => `:(literal)${entry}`)],
            gitOptionsForWorktree(worktreePath, sharedOptions)
          )
          const gitlinks = new Set<string>()
          for (const record of iterateNulDelimitedFields(stageStdout)) {
            const tab = record.indexOf('\t')
            if (tab !== -1 && record.startsWith('160000 ')) {
              gitlinks.add(record.slice(tab + 1).replace(/\/+$/, ''))
            }
          }
          paths = paths.filter((entry) => gitlinks.has(entry))
        }
        shouldCache = true
      } catch (error) {
        paths = []
        // Exit code 1 means `.gitmodules` parsed cleanly with zero matching submodule path entries.
        shouldCache = isGitConfigNoMatchError(error)
      }
    }
    if (shouldCache && cacheGeneration === submodulePathsCacheGeneration) {
      rememberSubmodulePaths(cacheKey, paths, Date.now())
    }
    return paths
  })
  return raceWithAbortFallback(sharedRead, signal, [])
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
  const parentDirectories = parentDirectoriesOf(gitPaths)
  if (parentDirectories.size === 0) {
    return [...relativePaths]
  }
  const gitlinks = new Set<string>()
  for (const args of bulkPathspecCommands(
    ['ls-files', '--stage', '-z', '--'],
    [...parentDirectories],
    worktreePath,
    options,
    directoryEntryPathspec
  )) {
    const { stdout } = await gitExecFileAsync(args, gitOptionsForWorktree(worktreePath, options))
    for (const record of iterateNulDelimitedFields(stdout)) {
      const entryPath = record.slice(record.indexOf('\t') + 1)
      if (record.startsWith('160000 ') && parentDirectories.has(entryPath)) {
        gitlinks.add(entryPath)
      }
    }
  }
  return gitlinks.size === 0
    ? [...relativePaths]
    : relativePaths.filter((_, index) => !hasAncestorInSet(gitPaths[index], gitlinks))
}

export function parentDirectoriesOf(gitPaths: readonly string[]): Set<string> {
  const parentDirectories = new Set<string>()
  for (const gitPath of gitPaths) {
    for (let slash = gitPath.indexOf('/'); slash > 0; slash = gitPath.indexOf('/', slash + 1)) {
      parentDirectories.add(gitPath.slice(0, slash))
    }
  }
  return parentDirectories
}

export function hasAncestorInSet(gitPath: string, directories: ReadonlySet<string>): boolean {
  for (let slash = gitPath.indexOf('/'); slash > 0; slash = gitPath.indexOf('/', slash + 1)) {
    if (directories.has(gitPath.slice(0, slash))) {
      return true
    }
  }
  return false
}

export function findContainingSubmodule(submodulePaths: string[], gitPath: string): string | null {
  let best: string | null = null
  for (const sub of submodulePaths) {
    if ((gitPath === sub || gitPath.startsWith(`${sub}/`)) && (!best || sub.length > best.length)) {
      best = sub
    }
  }
  return best
}
