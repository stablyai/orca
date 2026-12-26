import type {
  WorkerRequestTransport,
  WorkerThreadFactory
} from '../../worker-threads/worker-thread-transport'
import { removeStaleDurableWriteTempFiles } from '../../filesystem/durable-file-write'
import type { UsageScanWorkerRequest } from './usage-scan-worker-protocol'
import { usageSourceCachePath } from '../cache/usage-source-cache-file'
import { EventEmitter } from 'node:events'
import { createVibeHistoryWorkerOwner } from '../../native-chat/transcript-history/mistral-vibe/vibe-history-worker-owner'

export function createUsageScanWorkerTransport(
  factory: WorkerThreadFactory
): WorkerRequestTransport {
  const worker = factory()
  if (!('threadId' in worker) || typeof worker.threadId !== 'number' || worker.threadId < 1) {
    return worker
  }
  const owner = String(worker.threadId)
  const cachePaths = new Set<string>()
  const history = createVibeHistoryWorkerOwner()
  const events = new EventEmitter()
  let cleanup: Promise<void> | undefined
  let cleanupFailed = false
  const afterExit = () =>
    (cleanup ??= Promise.all([
      history.retired(),
      ...[...cachePaths].map((path) =>
        removeStaleDurableWriteTempFiles(path, { retiredOwner: owner })
      )
    ]).then(
      () => undefined,
      (error: unknown) => {
        cleanupFailed = true
        throw error
      }
    ))
  worker.on('message', (message) => {
    if (message?.type === 'vibe-history-lease') {
      history.accept(message)
    } else {
      events.emit('message', message)
    }
  })
  const reportError = (error: unknown) => {
    if (events.listenerCount('error')) {
      events.emit('error', error instanceof Error ? error : new Error(String(error)))
    }
  }
  worker.on('error', reportError)
  worker.on('exit', (code) => {
    void afterExit().then(
      () => events.emit('exit', code),
      (error: unknown) => {
        console.warn('[usage-scan] Worker cleanup failed', error)
        reportError(error)
      }
    )
  })
  return {
    on: (...args) => events.on(...args),
    off: (...args) => events.off(...args),
    removeAllListeners: () => events.removeAllListeners(),
    unref: () => worker.unref(),
    postMessage: (request: UsageScanWorkerRequest, transferList) => {
      if (request.operation !== 'appendVibeUsage') {
        cachePaths.add(
          request.operation === 'scan'
            ? request.sourceCache.path
            : usageSourceCachePath(request.cacheFile)
        )
      }
      worker.postMessage(request, transferList)
    },
    terminate: async () => {
      if (cleanupFailed) {
        cleanup = undefined
        cleanupFailed = false
      }
      const code = await worker.terminate()
      await afterExit()
      return code
    }
  }
}
