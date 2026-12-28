import { parentPort, workerData } from 'node:worker_threads'
import { serveRuntimeIpc, type RuntimeIpcLaunch } from './runtime-ipc-server'
import {
  serveWorkerThreadChildProcesses,
  type WorkerThreadChildPort
} from './worker-thread-child-process-server'
import type {
  HelperPing,
  HelperPong,
  WorkerThreadChildRequest
} from './worker-thread-child-process-protocol'
import { installWorkerSendLedger } from '../worker-threads/worker-send-ledger'

function helperProcessPort(): WorkerThreadChildPort {
  const send = process.send?.bind(process)
  if (!send) {
    throw new Error('Child process host must run with a parent port or an IPC channel.')
  }
  // The server decides when to stop; a signal to its whole group must not take its launcher first.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => {})
  }
  process.once('disconnect', () => process.exit(0))
  // Swallow a send that loses the race with the server's exit.
  const post = (event: unknown): void => void send(event, undefined, undefined, () => {})
  return {
    on: (event, listener) =>
      process.on(event, (request: WorkerThreadChildRequest | HelperPing) => {
        if (request === 'helper-ping') {
          post('helper-pong' satisfies HelperPong)
        } else {
          listener(request)
        }
      }),
    postMessage: post
  }
}

if (parentPort) {
  installWorkerSendLedger('orca-child-process-spawner')
}
if (parentPort && workerData === 'runtime-ipc') {
  const port = parentPort
  port.once('message', (launch: RuntimeIpcLaunch) => serveRuntimeIpc(port, launch))
} else {
  serveWorkerThreadChildProcesses(parentPort ?? helperProcessPort())
}
