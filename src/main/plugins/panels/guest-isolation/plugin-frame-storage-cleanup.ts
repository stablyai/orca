import { access, mkdir, unlink, writeFile } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { join } from 'node:path'
import { pluginFrameKey } from '../../../../shared/plugins/frames/plugin-frame-guest'

let refusingProxyPort: Promise<number> | null = null

/** A loopback listener that drops every connection: the proxy for traffic webRequest cannot see. */
export function startPluginFrameRefusingProxy(): Promise<number> {
  refusingProxyPort ??= new Promise<number>((resolve, reject) => {
    const server: Server = createServer((socket: Socket) => socket.destroy())
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        reject(new Error('refusing proxy has no port'))
        return
      }
      // Never keep the app alive for a listener that only ever says no.
      server.unref()
      resolve(address.port)
    })
  }).catch((error: unknown) => {
    refusingProxyPort = null
    throw error
  })
  return refusingProxyPort
}

function isEnoentError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

function partitionsDir(userDataPath: string): string {
  return join(userDataPath, 'Partitions')
}

function pendingClearMarkerPath(userDataPath: string, frameKey: string): string {
  return join(partitionsDir(userDataPath), `orca-plugin-${frameKey}.pending-clear`)
}

/** True if the partition directory exists on disk; false only on ENOENT, rethrows other errors. */
export async function hasPersistedFramePartition(
  userDataPath: string,
  frameKey: string
): Promise<boolean> {
  try {
    await access(join(partitionsDir(userDataPath), `orca-plugin-${frameKey}`))
    return true
  } catch (error) {
    if (isEnoentError(error)) {
      return false
    }
    throw error
  }
}

export function hasPersistedPluginFramePartition(
  userDataPath: string,
  pluginKey: string
): Promise<boolean> {
  return hasPersistedFramePartition(userDataPath, pluginFrameKey(pluginKey))
}

/** Persists a marker so a failed or interrupted clear is retried before the frame key can reopen. */
export async function markPendingFrameClear(userDataPath: string, frameKey: string): Promise<void> {
  await mkdir(partitionsDir(userDataPath), { recursive: true })
  await writeFile(pendingClearMarkerPath(userDataPath, frameKey), '1', 'utf8')
}

export function markPendingPluginFrameClear(
  userDataPath: string,
  pluginKey: string
): Promise<void> {
  return markPendingFrameClear(userDataPath, pluginFrameKey(pluginKey))
}

/** True if a pending-clear marker exists on disk; false only on ENOENT, rethrows other errors. */
export async function hasPendingFrameClearMarker(
  userDataPath: string,
  frameKey: string
): Promise<boolean> {
  try {
    await access(pendingClearMarkerPath(userDataPath, frameKey))
    return true
  } catch (error) {
    if (isEnoentError(error)) {
      return false
    }
    throw error
  }
}

export async function clearPendingFrameClearMarker(
  userDataPath: string,
  frameKey: string
): Promise<void> {
  try {
    await unlink(pendingClearMarkerPath(userDataPath, frameKey))
  } catch (error) {
    if (!isEnoentError(error)) {
      throw error
    }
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
