// ELECTRON_RUN_AS_NODE entry: imports must stay transitively Electron-free.
import { createPluginWorkerRuntime } from './child-runtime/plugin-host-runtime'
import {
  PLUGIN_WORKER_ENDS_GROUP,
  PLUGIN_WORKER_PARENT_WATCHDOG_ENV,
  startPluginWorkerParentWatchdog
} from './child-runtime/plugin-worker-parent-watchdog'
import { registerPluginWorkerSourceHooks } from './child-runtime/plugin-worker-source-hooks'
import { installPluginWorkerWindowsHideDefaults } from './child-runtime/plugin-worker-windows-hide'
import {
  PLUGIN_HOST_STRUCTURED_IPC_ENV,
  PLUGIN_WORKER_SHUTDOWN_GRACE_MS,
  pluginWorkerFatal
} from '../../../shared/plugins/workers/plugin-host-protocol'
import { pluginError, type PluginEnvelope } from '../../../shared/plugins/frames/plugin-protocol'
import {
  decodeStructuredValue,
  encodeStructuredValue
} from '../../../shared/runtime/structured-json-codec'

if (process.platform === 'win32') {
  installPluginWorkerWindowsHideDefaults()
}

const PARENT_GONE_ERROR = pluginError('unavailable', 'Orca is no longer running')
const useStructuredJson = process.env[PLUGIN_HOST_STRUCTURED_IPC_ENV] === '1'
delete process.env[PLUGIN_HOST_STRUCTURED_IPC_ENV]

function sendToParent(message: PluginEnvelope): void {
  // Why a callback: without one, a send to a dead parent (a closed channel, or EPIPE before IPC
  // reports the disconnect) emits an uncaught 'error' that kills a deactivating worker.
  process.send?.(useStructuredJson ? encodeStructuredValue(message) : message, (error) => {
    if (error) {
      // Fail host calls nobody will answer, so cleanup after an awaited `orca` call still runs.
      runtime.failPendingHostCalls(PARENT_GONE_ERROR)
    }
  })
}

const runtime = createPluginWorkerRuntime({
  send: sendToParent,
  exit: (code) => (code === 0 ? leave(0) : exitAfterFatal()),
  prepareModuleLoading: registerPluginWorkerSourceHooks
})

const holdsConnection = (): boolean => runtime.shutdownGraceMs() > PLUGIN_WORKER_SHUTDOWN_GRACE_MS

/** Orca ends what an exited one started, but Orca can be gone by then. Last, so that whatever the
 *  plugin does at its exit still runs. */
function endGroupAtExit(): void {
  if (holdsConnection() && process.platform !== 'win32') {
    process.off('exit', endGroup).on('exit', endGroup)
  }
}

function endGroup(): void {
  try {
    process.kill(-process.pid, 'SIGKILL')
  } catch {
    // It leads no group.
  }
}

function leave(code: number): void {
  endGroupAtExit()
  process.exit(code)
}

// Windows finds a connection holder's children only while it lives, so there Orca ends it after its
// fatal message; it leaves by itself only when Orca does not.
function exitAfterFatal(): void {
  if (process.platform === 'win32' && holdsConnection()) {
    setTimeout(() => process.exit(1), PLUGIN_WORKER_SHUTDOWN_GRACE_MS)
  } else {
    leave(1)
  }
}

// Escaped third-party errors must terminate the worker so supervision can restart it.
function dieFatally(error: unknown): void {
  try {
    sendToParent(
      pluginWorkerFatal(error instanceof Error ? (error.stack ?? error.message) : String(error))
    )
  } catch {
    // Channel already gone; nothing left to report to.
  }
  exitAfterFatal()
}

process.on('uncaughtException', dieFatally)
process.on('unhandledRejection', dieFatally)

function ignoreParentGoneError(): void {}

// Parent death closes the stdout/stderr pipes too, possibly before IPC reports it: a write there
// must not kill a worker that is still deactivating.
process.stdout.on('error', ignoreParentGoneError)
process.stderr.on('error', ignoreParentGoneError)

let parentWatchdogReady: Promise<void> | undefined
let markParentWatchdogShutdown: ((graceMs: number) => void) | undefined

// Parent death closes IPC: fail calls it will never answer, let deactivate release plugin
// resources within the shutdown grace, then exit rather than linger as an orphan.
process.on('disconnect', () => {
  // The plugin may leave by itself now.
  endGroupAtExit()
  markParentWatchdogShutdown?.(runtime.shutdownGraceMs())
  runtime.failPendingHostCalls(PARENT_GONE_ERROR)
  void runtime.shutdown()
})

const watchdogValue = process.env[PLUGIN_WORKER_PARENT_WATCHDOG_ENV]
const endsGroup = watchdogValue?.endsWith(PLUGIN_WORKER_ENDS_GROUP) === true
const watchdogOwner = watchdogValue?.replace(PLUGIN_WORKER_ENDS_GROUP, '')
delete process.env[PLUGIN_WORKER_PARENT_WATCHDOG_ENV]
if (watchdogOwner === 'backend' || watchdogOwner === '1') {
  const watchdog = startPluginWorkerParentWatchdog(dieFatally, {
    backend: watchdogOwner === 'backend',
    endsGroup
  })
  markParentWatchdogShutdown = watchdog.markShutdownStarted
  parentWatchdogReady = watchdog.ready.then(() => {
    parentWatchdogReady = undefined
  })
}

process.on('message', (raw: unknown) => {
  let message: unknown = raw
  if (useStructuredJson) {
    try {
      message = decodeStructuredValue(raw)
    } catch {
      return
    }
  }
  if (parentWatchdogReady) {
    void parentWatchdogReady.then(() => runtime.handleMessage(message))
  } else {
    void runtime.handleMessage(message)
  }
})
