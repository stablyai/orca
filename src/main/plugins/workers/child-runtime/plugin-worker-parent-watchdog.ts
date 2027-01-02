import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import { PLUGIN_WORKER_SHUTDOWN_GRACE_MS } from '#shared/plugins/workers/plugin-host-protocol'

export const PLUGIN_WORKER_PARENT_WATCHDOG_ENV = 'ORCA_PLUGIN_WORKER_PARENT_WATCHDOG'
export const PLUGIN_WORKER_PARENT_WATCHDOG_FD = 4
/** Added to the value when the worker leads a process group of its own. */
export const PLUGIN_WORKER_ENDS_GROUP = '-group'

// Cushion past the runtime's deactivate grace so a responsive worker exits cleanly before SIGKILL.
const WATCHDOG_KILL_CUSHION_MS = 500
// Leave scheduling headroom within the core's 2.5 s orphan limit.
const BACKEND_KILL_CUSHION_MS = 200

const WATCH_PARENT = `
const { parentPort, workerData } = require('node:worker_threads')
const { Socket } = require('node:net')
const shutdownStarted = new Int32Array(workerData.shutdownStarted)
const end = () => {
  try {
    if (workerData.endsGroup) process.kill(-process.pid, 'SIGKILL')
  } catch {}
  process.kill(process.pid, 'SIGKILL')
}
const socket = new Socket({ fd: workerData.fd, readable: true, writable: false })
socket.on('error', () => {})
socket.once('close', () => {
  setTimeout(() => {
    const shutdownGraceMs = Atomics.load(shutdownStarted, 0)
    if (workerData.extendShutdown && shutdownGraceMs > 0) {
      setTimeout(end, shutdownGraceMs)
      return
    }
    end()
  }, workerData.graceMs + workerData.cushionMs)
})
socket.resume()
parentPort.postMessage('ready')
`

type PluginWorkerParentWatchdog = {
  ready: Promise<void>
  markShutdownStarted: (graceMs: number) => void
}

export function startPluginWorkerParentWatchdog(
  onError: (error: unknown) => void,
  { backend, endsGroup }: { backend: boolean; endsGroup: boolean }
): PluginWorkerParentWatchdog {
  const shutdownStarted = new SharedArrayBuffer(4)
  const shutdownFlag = new Int32Array(shutdownStarted)
  // Watch a separate pipe so a blocked plugin cannot prevent the final kill.
  const watchdog = spawnWorkerThread(WATCH_PARENT, {
    name: 'orca-plugin-worker-parent-watchdog',
    eval: true,
    execArgv: [],
    resourceLimits: {
      codeRangeSizeMb: 8,
      maxYoungGenerationSizeMb: 2,
      maxOldGenerationSizeMb: 16
    },
    workerData: {
      fd: PLUGIN_WORKER_PARENT_WATCHDOG_FD,
      graceMs: PLUGIN_WORKER_SHUTDOWN_GRACE_MS,
      cushionMs: backend ? BACKEND_KILL_CUSHION_MS : WATCHDOG_KILL_CUSHION_MS,
      extendShutdown: !backend,
      // Not on Windows, where a job does it.
      endsGroup: endsGroup && process.platform !== 'win32',
      shutdownStarted
    }
  })
  let failed = false
  const fail = (error: unknown): void => {
    if (failed) {
      return
    }
    failed = true
    onError(error)
  }
  watchdog.once('error', fail)
  watchdog.once('exit', (code) => {
    fail(new Error(`plugin worker parent watchdog exited unexpectedly (code ${code})`))
  })
  const ready = new Promise<void>((resolve) => {
    watchdog.once('message', () => {
      watchdog.unref()
      resolve()
    })
  })
  return {
    ready,
    markShutdownStarted: (graceMs) => {
      Atomics.store(shutdownFlag, 0, graceMs)
    }
  }
}
