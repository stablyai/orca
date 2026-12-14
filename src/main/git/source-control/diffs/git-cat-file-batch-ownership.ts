import { readFile, realpath, stat } from 'node:fs/promises'
import * as path from 'node:path'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { InFlightPromiseDedupe } from '../../../../shared/concurrency/in-flight-promise-dedupe'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  gitReadOptionsForWorktree,
  type GitRuntimeOptions
} from '../../command-runner/git-runtime-options'
import { readGlobalAndSystemGitConfigSignature } from '../../remotes/effective-git-config-signature'
import { readWorkingTreeComponent } from '../input-stamps/worktree-diff-stamp'

const OWNERSHIP_VERIFY_TIMEOUT_MS = 5_000
const OWNERSHIP_VERIFY_TTL_MS = 5 * 60_000

type CachedOwnershipVerification = {
  expiresAt: number
  policySignature: string
}

// Cache per-worktree cwd-discovery verification paired with the protected-config signature so safe.directory edits revalidate immediately.
const verifiedGitDirCache = new BoundedMap<string, CachedOwnershipVerification>({ maxEntries: 512 })
const verifiedGitDirInFlight = new InFlightPromiseDedupe<boolean>()

export function clearVerifiedGitDirCache(): void {
  verifiedGitDirCache.clear()
  verifiedGitDirInFlight.clear()
}

function isMissingEntryError(error: unknown): boolean {
  const code =
    typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/**
 * Returns a stamp for replacement-ref safety on fixed-OID workers, or null when `refs/replace` exists or cannot be verified.
 * Includes packed-refs / reftable tables.list so newly packed replace refs invalidate cached fixed-OID workers.
 */
export async function readFixedOidReplaceSafeStamp(commonDir: string): Promise<string | null> {
  try {
    try {
      await stat(path.join(commonDir, 'refs', 'replace'))
      // Replacement refs present: fall back so pooled workers never return un-replaced bytes.
      return null
    } catch (error) {
      if (!isMissingEntryError(error)) {
        return null
      }
    }
    const [packedRefs, reftableTables] = await Promise.all([
      readWorkingTreeComponent(path.join(commonDir, 'packed-refs')),
      readFile(path.join(commonDir, 'reftable', 'tables.list'), 'utf8').then(
        (text) => text.trim(),
        (error: unknown) => {
          if (isMissingEntryError(error)) {
            return '-'
          }
          throw error
        }
      )
    ])
    return `${packedRefs.text}\0${reftableTables}`
  } catch {
    return null
  }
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
  const policySignatureBefore = await withDeadlineAndSignal(
    // Reuse the pool's lookup: a second discovery walk per warm read buys no extra proof.
    readGlobalAndSystemGitConfigSignature(worktreePath, located),
    OWNERSHIP_VERIFY_TIMEOUT_MS,
    options.signal,
    undefined
  )
  const cached = verifiedGitDirCache.get(key)
  if (
    cached &&
    cached.expiresAt > Date.now() &&
    policySignatureBefore !== undefined &&
    cached.policySignature === policySignatureBefore
  ) {
    return true
  }
  const { signal: _signal, ...sharedOptions } = options
  const inFlightKey = `${key}\0${policySignatureBefore ?? ''}\0${sharedOptions.admissionTier ?? ''}`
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
        if (ok && policySignatureBefore !== undefined) {
          const policySignatureAfter = await readGlobalAndSystemGitConfigSignature(
            worktreePath,
            located
          )
          if (policySignatureAfter === policySignatureBefore) {
            verifiedGitDirCache.set(key, {
              expiresAt: Date.now() + OWNERSHIP_VERIFY_TTL_MS,
              policySignature: policySignatureAfter
            })
          }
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
