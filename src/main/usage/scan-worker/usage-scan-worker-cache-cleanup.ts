import type {
  WorkerRequestTransport,
  WorkerThreadFactory
} from '../../worker-threads/worker-thread-transport'
import { removeStaleDurableWriteTempFiles } from '../../filesystem/durable-file-write'
import {
  isUsageScanWorkerOwnedChild,
  type UsageScanWorkerRequest
} from './usage-scan-worker-protocol'
import { usageSourceCachePath } from '../cache/usage-source-cache-file'

export function createUsageScanWorkerTransport(
  factory: WorkerThreadFactory
): WorkerRequestTransport {
  const worker = factory()
  if (!('threadId' in worker) || typeof worker.threadId !== 'number' || worker.threadId < 1) {
    return worker
  }
  const owner = String(worker.threadId)
  const cachePaths = new Set<string>()
  const ownedChildPids = new Set<number>()
  const trackOwnedChild = (message: unknown): void => {
    if (!isUsageScanWorkerOwnedChild(message)) {
      return
    }
    if (message.owned) {
      ownedChildPids.add(message.ownedChildPid)
    } else {
      ownedChildPids.delete(message.ownedChildPid)
    }
  }
  // A helper blocked in sync I/O cannot hear its IPC disconnect, so the worker's owner kills it.
  const killOwnedChildren = (): void => {
    for (const pid of ownedChildPids) {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // Already exited.
      }
    }
    ownedChildPids.clear()
  }
  worker.on('message', trackOwnedChild)
  process.once('exit', killOwnedChildren)
  return {
    on: (...args) => worker.on(...args),
    off: (...args) => worker.off(...args),
    removeAllListeners: () => {
      worker.removeAllListeners()
      worker.on('message', trackOwnedChild)
    },
    unref: () => worker.unref(),
    postMessage: (request: UsageScanWorkerRequest, transferList) => {
      cachePaths.add(
        request.operation === 'scan'
          ? request.sourceCache.path
          : usageSourceCachePath(request.cacheFile)
      )
      worker.postMessage(request, transferList)
    },
    terminate: async () => {
      let code: number
      try {
        code = await worker.terminate()
      } finally {
        process.off('exit', killOwnedChildren)
        killOwnedChildren()
      }
      // Only this exited worker's files are safe to reclaim while its replacement is running.
      await Promise.all(
        [...cachePaths].map((path) =>
          removeStaleDurableWriteTempFiles(path, { retiredOwner: owner })
        )
      )
      return code
    }
  }
}
