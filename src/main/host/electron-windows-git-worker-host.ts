import { MessageChannelMain, utilityProcess } from 'electron'
import { EventEmitter } from 'node:events'
import type { WorkerRequestTransport } from '../worker-threads/worker-thread-transport'
import {
  getProcessWorkerEntry,
  setWindowsGitWorkerFactory
} from '../worker-thread-child-process/worker-thread-child-process'

function startWindowsGitWorker(): WorkerRequestTransport {
  const child = utilityProcess.fork(getProcessWorkerEntry(), [], {
    serviceName: 'Orca Git',
    stdio: 'ignore'
  })
  const { port1, port2 } = new MessageChannelMain()
  const exited = Promise.withResolvers<number>()
  let exitCode: number | undefined
  let portClosed = false
  let portTransferred = false
  let finished = false
  const stop = (): void => {
    if (exitCode === undefined) {
      child.kill()
    }
  }
  const transport = Object.assign(new EventEmitter(), {
    postMessage: (message: unknown) => port2.postMessage(message),
    unref: () => {},
    terminate: () => {
      stop()
      return exited.promise
    }
  })
  const finish = (): void => {
    // Wait for queued PID and close messages to arrive before reporting worker loss.
    if (!finished && portClosed && exitCode !== undefined) {
      finished = true
      exited.resolve(exitCode)
      transport.emit('exit', exitCode)
    }
  }
  child.once('spawn', () => {
    try {
      child.postMessage(null, [port1])
      portTransferred = true
    } catch {
      port1.close()
      stop()
    }
  })
  child.on('error', (_type, location, report) => {
    if (transport.listenerCount('error') > 0) {
      transport.emit('error', new Error(`Git worker failed at ${location}: ${report}`))
    }
  })
  // Chromium retires the utility process after the app's quit handlers finish draining Git.
  child.once('exit', (code) => {
    exitCode = code
    if (!portTransferred) {
      port1.close()
    }
    finish()
  })
  port2.on('message', ({ data }) => transport.emit('message', data))
  port2.once('close', () => {
    portClosed = true
    stop()
    finish()
  })
  port2.start()
  return transport
}

export function installElectronWindowsGitWorkerHost(): void {
  if (process.platform === 'win32') {
    // Chromium starts a separate process so Git's pipe handles stay out of agent launches.
    setWindowsGitWorkerFactory(startWindowsGitWorker)
  }
}
