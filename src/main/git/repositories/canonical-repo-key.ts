import type { LocalGitExecOptions } from '../refs/resolution/repo-default-base-ref'
import type { GitExecOptions } from '../command-runner/git-exec-options'
import { parseWslUncPath, toWslExecutionSpace } from '../../../shared/file-access/wsl-paths'
import { normalizeRuntimePathForLocalPlatform } from '../../../shared/file-access/cross-platform-path'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import { resolveRevParsePath } from '../worktrees/catalog/worktree-path-comparison'

/** Fetch serialization and ref maintenance share a host-scoped Git common-dir identity across worktrees. */

export type CanonicalRepoKeyOptions = LocalGitExecOptions &
  Pick<GitExecOptions, 'signal' | 'canStart'>

const CACHE_MAX = 512
type CachedRepoKey = { key: string; commonDir?: string }
const cache = new Map<string, CachedRepoKey>()

function stripWindowsExtendedPrefix(rawPath: string): string {
  if (rawPath.startsWith('\\\\?\\UNC\\') || rawPath.startsWith('\\\\?\\unc\\')) {
    return `\\\\${rawPath.slice(8)}`
  }
  if (rawPath.startsWith('\\\\?\\')) {
    return rawPath.slice(4)
  }
  return rawPath
}

// Normalize Windows/WSL slash and case variants so `G:/repo` and `G:\repo` share one cache entry while keeping WSL/POSIX paths intact (#48150).
function normalizeRepoCachePath(repoPath: string, wslDistro?: string): string {
  if (wslDistro) {
    return normalizeRuntimePathForLocalPlatform(repoPath, 'linux')
  }
  return normalizeRuntimePathForLocalPlatform(
    stripWindowsExtendedPrefix(repoPath),
    process.platform
  )
}

/** Git < 2.31 echoes unsupported --path-format=absolute; resolve its relative answer to prevent key collisions. */
export function readGitCommonDir(stdout: string, repoPath: string): string | undefined {
  const commonDir = stdout
    .split('\n')
    .map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line))
    .findLast((line) => line.length > 0 && !line.startsWith('-'))
  return commonDir ? resolveRevParsePath(toWslExecutionSpace(repoPath), commonDir) : undefined
}

function remember(cacheKey: string, value: CachedRepoKey): string {
  cache.delete(cacheKey)
  cache.set(cacheKey, value)
  while (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next()
    if (oldest.done) {
      break
    }
    cache.delete(oldest.value)
  }
  return value.key
}

/** A missing answer or caller-path fallback is not a verified shared repository identity. */
export function peekGitCommonDir(
  repoPath: string,
  options: Pick<CanonicalRepoKeyOptions, 'wslDistro'> = {}
): string | undefined {
  const runtimeKey = options.wslDistro ? `wsl:${options.wslDistro}` : 'local'
  const normalizedPath = normalizeRepoCachePath(repoPath, options.wslDistro)
  return cache.get(`${runtimeKey}::${normalizedPath}`)?.commonDir
}

/** `${runtimeKey}::${gitCommonDir}`, falling back to the caller's path. */
export async function getCanonicalRepoKey(
  repoPath: string,
  options: CanonicalRepoKeyOptions = {}
): Promise<string> {
  const runtimeKey = options.wslDistro ? `wsl:${options.wslDistro}` : 'local'
  const normalizedPath = normalizeRepoCachePath(repoPath, options.wslDistro)
  const cacheKey = `${runtimeKey}::${normalizedPath}`
  const cached = cache.get(cacheKey)
  if (cached !== undefined) {
    return remember(cacheKey, cached)
  }
  try {
    const { stdout } = await gitExecFileAsync(
      ['rev-parse', '--path-format=absolute', '--git-common-dir'],
      { cwd: repoPath, ...options }
    )
    const commonDir = readGitCommonDir(stdout, repoPath)
    if (commonDir) {
      return remember(cacheKey, {
        key: `${runtimeKey}::${commonDir}`,
        // Drive-path routing may change Git hosts; only unambiguous namespaces prove provenance.
        ...(process.platform !== 'win32' || parseWslUncPath(repoPath) ? { commonDir } : {})
      })
    }
  } catch (error) {
    // Cancellation is unavailable identity, not a caller-path identity to cache.
    if (options.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
      throw error
    }
    // The caller path remains a safe serialization key when canonicalization fails.
  }
  return remember(cacheKey, { key: cacheKey })
}
