import { MessageChannelMain, utilityProcess } from 'electron'
import { EventEmitter } from 'node:events'
import type { WorkerRequestTransport } from '../worker-threads/worker-thread-transport'
import {
  getProcessWorkerEntry,
  setWindowsGitWorkerFactory
} from '../worker-thread-child-process/worker-thread-child-process'

const GIT_UTILITY_READY_TIMEOUT_MS = 4_000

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
  let ready = false
  let startExpired = false
  const pending: unknown[] = []
  const stop = (): void => {
    if (exitCode === undefined) {
      child.kill()
    }
  }
  const startupDeadline = setTimeout(() => {
    startExpired = true
    pending.length = 0
    port2.close()
    stop()
    finish()
  }, GIT_UTILITY_READY_TIMEOUT_MS)
  startupDeadline.unref()
  const transport = Object.assign(new EventEmitter(), {
    postMessage: (message: unknown) => {
      if (ready) {
        port2.postMessage(message)
      } else {
        pending.push(message)
      }
    },
    unref: () => {},
    terminate: () => {
      stop()
      return exited.promise
    }
  })
  const finish = (): void => {
    // Wait for queued PID and close messages to arrive before reporting worker loss.
    if (!finished && (startExpired || (portClosed && exitCode !== undefined))) {
      finished = true
      exited.resolve(exitCode ?? 1)
      transport.emit('exit', exitCode ?? 1)
    }
  }
  child.once('spawn', () => {
    if (startExpired) {
      stop()
      return
    }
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
    clearTimeout(startupDeadline)
    pending.length = 0
    exitCode = code
    if (!portTransferred) {
      port1.close()
    }
    if (!ready) {
      // Before ready, no spawn requests crossed the port, even if transfer failed silently.
      portClosed = true
      port2.close()
    }
    finish()
  })
  port2.on('message', ({ data }) => {
    if (startExpired || (exitCode !== undefined && !ready)) {
      return
    }
    if (data.type === 'ready') {
      clearTimeout(startupDeadline)
      ready = true
      transport.emit('message', data)
      try {
        for (const message of pending.splice(0)) {
          port2.postMessage(message)
        }
      } catch (error) {
        transport.emit('error', error)
        stop()
      }
      return
    }
    transport.emit('message', data)
  })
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
