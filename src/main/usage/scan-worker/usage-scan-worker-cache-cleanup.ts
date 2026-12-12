import type {
  WorkerRequestTransport,
  WorkerThreadFactory
} from '../../worker-threads/worker-thread-transport'
import { removeStaleDurableWriteTempFiles } from '../../filesystem/durable-file-write'
import type { UsageScanWorkerRequest } from './usage-scan-worker-protocol'
import { usageSourceCachePath } from '../cache/usage-source-cache-file'
import { EventEmitter } from 'node:events'
import { createVibeHistoryWorkerOwner } from '../../mistral-vibe/vibe-history-worker-owner'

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
  const afterExit = () =>
    (cleanup ??= Promise.all([
      history.retired(),
      ...[...cachePaths].map((path) =>
        removeStaleDurableWriteTempFiles(path, { retiredOwner: owner })
      )
    ]).then(() => undefined))
  worker.on('message', (message) => {
    if (message?.type === 'vibe-history-lease') {
      history.accept(message)
    } else {
      events.emit('message', message)
    }
  })
  worker.on('error', (error) => {
    if (events.listenerCount('error')) {
      events.emit('error', error)
    }
  })
  worker.on('exit', (code) => {
    void afterExit().then(
      () => events.emit('exit', code),
      (error: unknown) => {
        console.warn('[usage-scan] Worker cleanup failed', error)
        events.emit('exit', code)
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
      const code = await worker.terminate()
      await afterExit()
      return code
    }
  }
}
