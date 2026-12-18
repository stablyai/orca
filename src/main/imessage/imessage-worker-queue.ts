import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../worker-threads/worker-thread-entry-path'
import { WorkerThreadRequestQueue } from '../worker-threads/worker-thread-request-queue'
import { spawnWorkerThread } from '../worker-threads/worker-thread-spawn'
import { imessageWorkerData } from './imessage-switch'
import type { Command, Probe, Result } from './imessage-transport'

export function createIMessageWorkerQueue(userData: string, idleTeardownMs = 2_147_483_647) {
  const unavailable = () => 'IMESSAGE_UNAVAILABLE'
  return new WorkerThreadRequestQueue<
    { id: number; command: Command | Probe },
    Result & { id: number }
  >({
    factory: () => {
      const workerData = imessageWorkerData(userData)
      if (!workerData) {
        throw new Error(unavailable())
      }
      const path = resolveWorkerThreadEntryPath(
        currentWorkerEntryLayout(__dirname),
        'imessage-worker-entry.js'
      )
      return spawnWorkerThread(path, { name: 'topo-imessage', workerData })
    },
    maxConsecutiveDeaths: 1,
    idleTeardownMs,
    awaitRetirement: true,
    queueCap: { maxQueuedCalls: 8, describeFull: unavailable },
    createUnavailableError: () => new Error(unavailable()),
    describeTimeout: unavailable,
    describeExit: unavailable,
    describeCrashLoop: unavailable,
    onUnavailable: () => {}
  })
}
