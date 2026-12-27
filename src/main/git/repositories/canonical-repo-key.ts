import type { LocalGitExecOptions } from '../refs/resolution/repo-default-base-ref'
import type { GitExecOptions } from '../command-runner/git-exec-options'
import { InFlightPromiseDedupe } from '../../../shared/concurrency/in-flight-promise-dedupe'
import { parseWslUncPath, toWslExecutionSpace } from '../../../shared/file-access/wsl-paths'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import { resolveRevParsePath } from '../worktrees/catalog/worktree-path-comparison'

/** Fetch serialization and ref maintenance share a host-scoped Git common-dir identity across worktrees. */

export type CanonicalRepoKeyOptions = LocalGitExecOptions &
  Pick<GitExecOptions, 'signal' | 'canStart'>

const CACHE_MAX = 512
type CachedRepoKey = { key: string; commonDir?: string }
const cache = new Map<string, CachedRepoKey>()
const inFlight = new InFlightPromiseDedupe<string>(30_000)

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
  return cache.get(`${runtimeKey}::${repoPath}`)?.commonDir
}

/** Cached `${runtimeKey}::${gitCommonDir}` (or caller-path fallback) without launching Git on the caller's turn. */
export function peekCanonicalRepoKey(
  repoPath: string,
  options: Pick<CanonicalRepoKeyOptions, 'wslDistro'> = {}
): string | undefined {
  const runtimeKey = options.wslDistro ? `wsl:${options.wslDistro}` : 'local'
  return cache.get(`${runtimeKey}::${repoPath}`)?.key
}

/** `${runtimeKey}::${gitCommonDir}`, falling back to the caller's path. */
export async function getCanonicalRepoKey(
  repoPath: string,
  options: CanonicalRepoKeyOptions = {}
): Promise<string> {
  const runtimeKey = options.wslDistro ? `wsl:${options.wslDistro}` : 'local'
  const cacheKey = `${runtimeKey}::${repoPath}`
  const cached = cache.get(cacheKey)
  if (cached !== undefined) {
    return remember(cacheKey, cached)
  }
  const resolve = async (): Promise<string> => {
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
  if (options.signal || options.canStart) {
    return resolve()
  }
  return inFlight.run(JSON.stringify([cacheKey, options.admissionTier]), resolve)
}
