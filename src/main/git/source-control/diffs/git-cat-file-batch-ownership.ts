import { realpath } from 'node:fs/promises'
import * as path from 'node:path'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { InFlightPromiseDedupe } from '../../../../shared/concurrency/in-flight-promise-dedupe'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  gitReadOptionsForWorktree,
  type GitRuntimeOptions
} from '../../command-runner/git-runtime-options'

const OWNERSHIP_VERIFY_TIMEOUT_MS = 5_000
const OWNERSHIP_VERIFY_TTL_MS = 5 * 60_000

// Cache per-worktree cwd-discovery verification so --git-dir never bypasses safe.directory / safe.bareRepository.
const verifiedGitDirCache = new BoundedMap<string, number>({ maxEntries: 512 })
const verifiedGitDirInFlight = new InFlightPromiseDedupe<boolean>()

export function clearVerifiedGitDirCache(): void {
  verifiedGitDirCache.clear()
  verifiedGitDirInFlight.clear()
}

export function withDeadlineAndSignal<T>(
  promise: Promise<T>,
  deadlineMs: number,
  signal: AbortSignal | undefined,
  fallback: T
): Promise<T> {
  if (signal?.aborted) {
    return Promise.resolve(fallback)
  }
  return new Promise<T>((resolve) => {
    let settled = false
    const finish = (value: T): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve(value)
    }
    const onAbort = (): void => finish(fallback)
    const timer = setTimeout(() => finish(fallback), deadlineMs)
    timer.unref?.()
    signal?.addEventListener('abort', onAbort, { once: true })
    void promise.then(finish, () => finish(fallback))
  })
}

export async function verifyWorktreeGitDirOwnership(
  worktreePath: string,
  located: { gitDir: string; commonDir: string },
  options: GitRuntimeOptions
): Promise<boolean> {
  const key = JSON.stringify([
    worktreePath,
    located.gitDir,
    located.commonDir,
    process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER ?? '',
    process.env.GIT_CONFIG_GLOBAL ?? '',
    process.env.GIT_CONFIG_SYSTEM ?? '',
    process.env.GIT_CONFIG_NOSYSTEM ?? ''
  ])
  const cachedUntil = verifiedGitDirCache.get(key)
  if (cachedUntil !== undefined && cachedUntil > Date.now()) {
    return true
  }
  const { signal: _signal, ...sharedOptions } = options
  const inFlightKey = `${key}\0${sharedOptions.admissionTier ?? ''}`
  return withDeadlineAndSignal(
    verifiedGitDirInFlight.run(inFlightKey, async () => {
      try {
        const { stdout } = await gitExecFileAsync(
          ['-c', 'core.fsmonitor=false', 'rev-parse', '--git-dir', '--git-common-dir'],
          {
            ...gitReadOptionsForWorktree(worktreePath, sharedOptions),
            timeout: OWNERSHIP_VERIFY_TIMEOUT_MS
          }
        )
        const lines = stdout
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
        if (lines.length < 2) {
          return false
        }
        const [actualGitDir, actualCommonDir, expectedGitDir, expectedCommonDir] =
          await Promise.all([
            realpath(path.resolve(worktreePath, lines[0])),
            realpath(path.resolve(worktreePath, lines[1])),
            realpath(located.gitDir),
            realpath(located.commonDir)
          ])
        const norm = (value: string): string =>
          process.platform === 'win32' ? value.toLowerCase() : value
        const ok =
          norm(actualGitDir) === norm(expectedGitDir) &&
          norm(actualCommonDir) === norm(expectedCommonDir)
        if (ok) {
          verifiedGitDirCache.set(key, Date.now() + OWNERSHIP_VERIFY_TTL_MS)
        }
        return ok
      } catch {
        return false
      }
    }),
    OWNERSHIP_VERIFY_TIMEOUT_MS,
    options.signal,
    false
  )
}
