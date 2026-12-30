import { parentPort, workerData } from 'node:worker_threads'
import { installWorkerSendLedger } from '../worker-threads/worker-send-ledger'
import { collectBundle } from '../observability/bundle'

installWorkerSendLedger('orca-diagnostic-bundle')
parentPort?.postMessage(collectBundle(workerData))
