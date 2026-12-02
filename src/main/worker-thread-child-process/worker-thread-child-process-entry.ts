import { forkProcess } from '@orca/process-host/fork-process'
import { parentPort, workerData, type MessagePort } from 'node:worker_threads'
import { installWorkerSendLedger } from '../worker-threads/worker-send-ledger'
import type {
  WindowsGitSpawnerProcess,
  WorkerThreadChildRequest
} from './worker-thread-child-process-protocol'
import {
  serveWorkerThreadChildProcesses,
  type WorkerThreadChildPort
} from './worker-thread-child-process-server'

function forwardWindowsGitSpawns(
  port: MessagePort,
  { entry, runAsBun }: WindowsGitSpawnerProcess
): void {
  // CreateProcessW can block for seconds. Start the isolated process from the worker thread.
  const child = forkProcess({
    modulePath: entry,
    execArgv: [],
    serialization: 'advanced',
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      ...(runAsBun ? { BUN_BE_BUN: '1' } : {})
    }
  })
  process.once('exit', () => child.kill())
  child.on('error', (error) => {
    if (child.pid === undefined) {
      throw error
    }
  })
  child.once('close', (code) => process.exit(code ?? 1))
  child.on('message', (event) => port.postMessage(event))
  port.on('message', (request: WorkerThreadChildRequest) => {
    if (child.connected) {
      child.send(request, () => {})
    }
  })
}

if (parentPort) {
  installWorkerSendLedger('orca-child-process-spawner')
  if (workerData) {
    forwardWindowsGitSpawns(parentPort, workerData)
  } else {
    serveWorkerThreadChildProcesses(parentPort)
  }
} else if (process.send) {
  process.once('disconnect', () => process.exit(0))
  const port: WorkerThreadChildPort = {
    on: (event, listener) => process.on(event, listener),
    postMessage: (event) => process.send?.(event, () => {})
  }
  serveWorkerThreadChildProcesses(port)
} else {
  throw new Error('Worker-thread child process host must run with a parent port.')
}
