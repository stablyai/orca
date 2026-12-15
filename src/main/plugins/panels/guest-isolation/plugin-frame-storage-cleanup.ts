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

/** Per-frameKey async serialization queue so storage clears never race fresh guest preparation. */
export class FrameStorageOpQueue {
  private readonly ops = new Map<string, Promise<unknown>>()

  wait(frameKey: string): Promise<unknown> {
    return this.ops.get(frameKey)?.catch(() => {}) ?? Promise.resolve()
  }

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
