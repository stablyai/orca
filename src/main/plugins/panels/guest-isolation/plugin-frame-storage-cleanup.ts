import { access } from 'node:fs/promises'
import { join } from 'node:path'

function isEnoentError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

/** True if the partition directory exists on disk; false only on ENOENT, rethrows other errors. */
export async function hasPersistedFramePartition(
  userDataPath: string,
  frameKey: string
): Promise<boolean> {
  try {
    await access(join(userDataPath, 'Partitions', `orca-plugin-${frameKey}`))
    return true
  } catch (error) {
    if (isEnoentError(error)) {
      return false
    }
    throw error
  }
}

/** Waits for both storage and cache clears to settle before throwing so a fast rejection cannot race fresh writes. */
export async function clearPartitionStorageAndCacheSettled(
  sess: Pick<Electron.Session, 'clearStorageData' | 'clearCache'>
): Promise<void> {
  const results = await Promise.allSettled([sess.clearStorageData(), sess.clearCache()])
  const rejected = results.find((result) => result.status === 'rejected')
  if (rejected && rejected.status === 'rejected') {
    throw rejected.reason
  }
}

/** Per-frameKey async serialization queue so storage clears never race fresh guest preparation. */
export class FrameStorageOpQueue {
  private readonly ops = new Map<string, Promise<unknown>>()

  run<T>(frameKey: string, task: () => Promise<T>): Promise<T> {
    const prev = this.ops.get(frameKey) ?? Promise.resolve()
    const next = prev.catch(() => {}).then(task)
    const settled = next.then(
      () => {},
      () => {}
    )
    this.ops.set(frameKey, settled)
    void settled.finally(() => {
      if (this.ops.get(frameKey) === settled) {
        this.ops.delete(frameKey)
      }
    })
    return next
  }
}
