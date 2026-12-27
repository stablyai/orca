// The work store through the bots DB worker's real client, queue and handler, on a real file.
import { inProcessWorker } from '../../worker-threads/in-process-worker.test-fixture'
import { vi } from 'vitest'
import * as workerThreads from '../../worker-threads/worker-thread-spawn'
import type { WorkerRequestTransport } from '../../worker-threads/worker-thread-transport'
import type { BotWorkRemote } from './bot-work-ops'
import { BotsDbWorkerClient } from '../db-worker/bots-db-worker-client'
import { closeBotsDbStores, handleBotsDbRequest } from '../db-worker/bots-db-worker-entry'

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
  vi.spyOn(threads, 'spawnWorkerThread').mockImplementation((entry, options) =>
    options.name === 'orca-bots-db'
      ? inProcessWorker(handleBotsDbRequest).factory()
      : spawn(entry, options)
  )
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
