// The work store through the bots DB worker's real client, queue and handler, on a real file.
import { inProcessWorker } from '../../worker-threads/in-process-worker.test-fixture'
import type { BotWorkRemote } from './bot-work-ops'
import { BotsDbWorkerClient } from '../db-worker/bots-db-worker-client'
import { closeBotsDbStores, handleBotsDbRequest } from '../db-worker/bots-db-worker-entry'

/** The bots DB worker's real client and queue on its handler in process: the entry is build output.
 *  Its stores stay open until `closeBotsDbStores`. */
export function inProcessBotsDbWorkerClient(): BotsDbWorkerClient {
  return new BotsDbWorkerClient(inProcessWorker(handleBotsDbRequest).factory)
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
