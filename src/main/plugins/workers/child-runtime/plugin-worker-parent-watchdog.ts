import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import { PLUGIN_WORKER_SHUTDOWN_GRACE_MS } from '../../../../shared/plugins/workers/plugin-host-protocol'

export const PLUGIN_WORKER_PARENT_WATCHDOG_ENV = 'ORCA_PLUGIN_WORKER_PARENT_WATCHDOG'

const WATCH_PARENT = `
const { parentPort, workerData } = require('node:worker_threads')
const { Socket } = require('node:net')
const socket = new Socket({ fd: 4, readable: true, writable: false })
socket.once('error', () => {})
socket.once('close', () => {
  setTimeout(() => process.kill(process.pid, 'SIGKILL'), workerData)
})
socket.resume()
parentPort.postMessage('ready')
`

export function startWindowsPluginWorkerParentWatchdog(
  onError: (error: unknown) => void
): Promise<void> {
  // Watch a separate pipe so a blocked plugin cannot prevent the final kill.
  const watchdog = spawnWorkerThread(WATCH_PARENT, {
    name: 'orca-plugin-worker-parent-watchdog',
    eval: true,
    execArgv: [],
    workerData: PLUGIN_WORKER_SHUTDOWN_GRACE_MS
  })
  watchdog.once('error', onError)
  return new Promise((resolve) => {
    watchdog.once('message', () => resolve()).unref()
  })
}
