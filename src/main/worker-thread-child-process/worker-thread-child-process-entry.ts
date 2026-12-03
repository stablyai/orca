import { parentPort } from 'node:worker_threads'
import { installWorkerSendLedger } from '../worker-threads/worker-send-ledger'
import {
  serveWorkerThreadChildProcesses,
  type WorkerThreadChildPort
} from './worker-thread-child-process-server'

if (parentPort) {
  installWorkerSendLedger('orca-child-process-spawner')
  serveWorkerThreadChildProcesses(parentPort)
} else if (process.parentPort) {
  process.parentPort.once('message', ({ ports }) => {
    const port = ports[0]
    const workerPort: WorkerThreadChildPort = {
      on: (event, listener) => port.on(event, ({ data }) => listener(data)),
      postMessage: (event) => port.postMessage(event),
      copiesOutput: true
    }
    serveWorkerThreadChildProcesses(workerPort)
    port.start()
  })
} else {
  throw new Error('Worker-thread child process host must run with a parent port.')
}
