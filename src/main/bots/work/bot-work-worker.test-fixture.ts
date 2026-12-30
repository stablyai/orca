// The work store through the bots DB worker's real client, queue and handler, on a real file.
import { inProcessWorker } from '../../worker-threads/in-process-worker.test-fixture'
import { vi } from 'vitest'
import * as workerThreads from '../../worker-threads/worker-thread-spawn'
import type { WorkerRequestTransport } from '../../worker-threads/worker-thread-transport'
import type { BotWorkRemote } from './bot-work-ops'
import { BotsDbWorkerClient } from '../db-worker/bots-db-worker-client'
import type { BotsDbWorkerRequest } from '../db-worker/bots-db-worker-protocol'
import { closeBotsDbStores, handleBotsDbRequest } from '../db-worker/bots-db-worker-entry'
import { handleOrchestrationWrite } from '../../runtime/orchestration/db/writer-worker/orchestration-writer-entry'
import type { OrchestrationWriterRequest } from '../../runtime/orchestration/db/writer-worker/orchestration-writer-protocol'

/** The bots DB worker's real client and queue on its handler in process: the entry is build output.
 *  Its stores stay open until `closeBotsDbStores`. */
export function inProcessBotsDbWorkerClient(): BotsDbWorkerClient {
  return new BotsDbWorkerClient(inProcessWorker(handleBotsDbRequest).factory)
}

/** Every bots DB worker this test's runtimes start answers in process. */
export function runBotsDbWorkerInProcess(): void {
  const spawn = workerThreads.spawnWorkerThread
  const threads: { spawnWorkerThread(...args: Parameters<typeof spawn>): WorkerRequestTransport } =
    workerThreads
  vi.spyOn(threads, 'spawnWorkerThread').mockImplementation((entry, options) => {
    if (options.name === 'orca-orchestration-db') {
      return inProcessWorker((request: OrchestrationWriterRequest) =>
        handleOrchestrationWrite(request)
      ).factory()
    }
    if (options.name !== 'orca-bots-db') {
      return spawn(entry, options)
    }
    const readOnly =
      typeof options.workerData === 'object' &&
      options.workerData !== null &&
      'readOnly' in options.workerData &&
      options.workerData.readOnly === true
    return inProcessWorker((request: BotsDbWorkerRequest) =>
      handleBotsDbRequest(request, Date.now(), { readOnly })
    ).factory()
  })
}

export function workerBotWork(path: string): { store: BotWorkRemote; dispose: () => void } {
  const client = inProcessBotsDbWorkerClient()
  return {
    store: client.work(path),
    dispose: () => {
      client.dispose()
      closeBotsDbStores()
    }
  }
}
