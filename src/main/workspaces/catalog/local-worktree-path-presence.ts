import type { Dir } from 'node:fs'
import { opendir, stat } from 'node:fs/promises'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import { abortSignalWithTimeout } from '../../lib/abort-signal-with-timeout'

// Share a concurrency bound across polling callers so slow mounts cannot multiply libuv work.
const LOCAL_WORKTREE_PATH_PROBE_CONCURRENCY = 2
export const LOCAL_WORKTREE_PATH_PROBE_TIMEOUT_MS = 2_000
const localWorktreePathProbeSemaphore = new PrioritySemaphore(LOCAL_WORKTREE_PATH_PROBE_CONCURRENCY)

type LocalWorktreePathPresence = 'directory' | 'other' | 'missing' | 'unknown'
type LocalDirectoryEmptiness = 'empty' | 'nonempty' | 'missing' | 'unknown'

async function runBoundedPathProbe<T>(
  signal: AbortSignal,
  unknown: T,
  probe: () => Promise<T>
): Promise<T> {
  let release: () => void
  try {
    release = await localWorktreePathProbeSemaphore.acquire(0, signal)
  } catch {
    return unknown
  }
  if (signal.aborted) {
    release()
    return unknown
  }
  const pending = probe().finally(release)
  if (signal.aborted) {
    return unknown
  }
  return new Promise((resolve) => {
    const finish = (value: T): void => {
      signal.removeEventListener('abort', onAbort)
      resolve(value)
    }
    const onAbort = (): void => finish(unknown)
    signal.addEventListener('abort', onAbort, { once: true })
    void pending.then(finish)
  })
}

function probeLocalWorktreePath(
  pathValue: string,
  signal: AbortSignal
): Promise<LocalWorktreePathPresence> {
  return runBoundedPathProbe(signal, 'unknown', () =>
    stat(pathValue).then(
      (info) => (info.isDirectory() ? ('directory' as const) : ('other' as const)),
      (error) => {
        const code = (error as NodeJS.ErrnoException | undefined)?.code
        return code === 'ENOENT' || code === 'ENOTDIR' ? ('missing' as const) : ('unknown' as const)
      }
    )
  )
}

function probeLocalDirectoryEmptiness(
  pathValue: string,
  signal: AbortSignal
): Promise<LocalDirectoryEmptiness> {
  return runBoundedPathProbe(signal, 'unknown', async () => {
    let dir: Dir | undefined
    try {
      dir = await opendir(pathValue, { bufferSize: 1 })
      if (signal.aborted) {
        return 'unknown'
      }
      return (await dir.read()) === null ? 'empty' : 'nonempty'
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code
      if (code === 'EACCES' || code === 'EPERM') {
        // It is there, and a folder nobody may list is no empty mount point.
        return 'nonempty'
      }
      return code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unknown'
    } finally {
      await dir?.close().catch(() => {})
    }
  })
}

export function localWorktreePathPresence(
  pathValue: string,
  options: { signal?: AbortSignal } = {}
): Promise<LocalWorktreePathPresence> {
  return probeLocalWorktreePath(
    pathValue,
    abortSignalWithTimeout(options.signal, LOCAL_WORKTREE_PATH_PROBE_TIMEOUT_MS)
  )
}

/** Stops at the first directory entry so large folders are never enumerated. */
export function localWorktreeDirectoryEmptiness(
  pathValue: string,
  options: { signal?: AbortSignal } = {}
): Promise<LocalDirectoryEmptiness> {
  return probeLocalDirectoryEmptiness(
    pathValue,
    abortSignalWithTimeout(options.signal, LOCAL_WORKTREE_PATH_PROBE_TIMEOUT_MS)
  )
}

export async function localWorktreePathsExistOrAreUnverifiable(
  pathValues: readonly string[],
  options: { signal?: AbortSignal } = {}
): Promise<ReadonlyMap<string, boolean>> {
  const uniquePaths = [...new Set(pathValues)]
  if (uniquePaths.length === 0) {
    return new Map()
  }
  const signal = abortSignalWithTimeout(options.signal, LOCAL_WORKTREE_PATH_PROBE_TIMEOUT_MS)
  const results = await mapWithConcurrency(
    uniquePaths,
    LOCAL_WORKTREE_PATH_PROBE_CONCURRENCY,
    async (pathValue) =>
      [pathValue, (await probeLocalWorktreePath(pathValue, signal)) !== 'missing'] as const
  )
  return new Map(results)
}
