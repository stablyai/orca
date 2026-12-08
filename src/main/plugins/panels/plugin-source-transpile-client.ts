import { existsSync } from 'node:fs'
import { spawnWorkerThread } from '../../worker-threads/worker-thread-spawn'
import type { WorkerRequestTransport } from '../../worker-threads/worker-thread-transport'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../worker-threads/worker-thread-entry-path'
import type {
  PluginSourceTranspiled,
  PluginSourceTranspileRequest,
  PluginSourceTranspileWorkerMessage
} from './source-transpilation/plugin-source-transpile-protocol'

/** A file still transpiling after this is cut short: its worker is terminated and replaced. */
export const PLUGIN_SOURCE_MODULE_BUDGET_MS = 2_000
/** A new worker not ready after this is terminated, so one that never comes up still fails. */
const WORKER_BOOT_BUDGET_MS = 10_000
/** Retire the warm transpiler isolate after idle so one-shot plugin loads do not pin a V8 isolate. */
const WORKER_IDLE_TEARDOWN_MS = 60_000

export type PluginSourceTranspile = (
  relativePath: string,
  source: string
) => Promise<PluginSourceTranspiled>

/** The part of a worker the client uses, so tests can inject their own thread. */
export type PluginSourceTranspileWorker = Omit<WorkerRequestTransport, 'removeAllListeners'>

const WORKER_ENTRY_FILENAME = 'plugin-source-transpile-worker-entry.js'

function defaultWorkerFactory(): PluginSourceTranspileWorker {
  const path = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    WORKER_ENTRY_FILENAME
  )
  if (!existsSync(path)) {
    throw new Error(`plugin source transpile worker entry not found: ${path}`)
  }
  return spawnWorkerThread(path, { name: 'orca-plugin-transpile' })
}

/**
 * One lazily started worker, kept warm and shared, transpiling one file at a time. A request over
 * the budget, or a worker crash, terminates the worker; the next request starts a fresh one. The
 * budget starts once the worker reports ready, so cold start does not count against a file.
 */
export function createPluginSourceTranspileClient(
  options: {
    createWorker?: () => PluginSourceTranspileWorker
    budgetMs?: number
    idleTeardownMs?: number
  } = {}
): PluginSourceTranspile {
  const createWorker = options.createWorker ?? defaultWorkerFactory
  const budgetMs = options.budgetMs ?? PLUGIN_SOURCE_MODULE_BUDGET_MS
  const idleTeardownMs = options.idleTeardownMs ?? WORKER_IDLE_TEARDOWN_MS
  let worker: PluginSourceTranspileWorker | null = null
  let workerReady = false
  let detachWorkerLifecycle: (() => void) | null = null
  let nextId = 0
  let pendingCount = 0
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let queue: Promise<unknown> = Promise.resolve()

  const clearIdleTimer = (): void => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
  }

  const discardWorker = (target: PluginSourceTranspileWorker, terminate: boolean): void => {
    if (worker !== target) {
      return
    }
    clearIdleTimer()
    detachWorkerLifecycle?.()
    detachWorkerLifecycle = null
    worker = null
    workerReady = false
    if (terminate) {
      void target.terminate().catch(() => {})
    }
  }

  const scheduleIdleTeardown = (): void => {
    clearIdleTimer()
    if (!worker || pendingCount > 0 || idleTeardownMs <= 0) {
      return
    }
    idleTimer = setTimeout(() => {
      idleTimer = null
      if (worker && pendingCount === 0) {
        discardWorker(worker, true)
      }
    }, idleTeardownMs)
    idleTimer.unref?.()
  }

  const runOne = (request: PluginSourceTranspileRequest): Promise<PluginSourceTranspiled> =>
    new Promise((resolve) => {
      clearIdleTimer()
      let active: PluginSourceTranspileWorker
      try {
        if (!worker) {
          const created = createWorker()
          // Watch the warm worker across idle gaps so an unexpected exit or error never leaves a dead handle cached or throws uncaught.
          const onWorkerExit = (): void => discardWorker(created, false)
          const onWorkerError = (): void => discardWorker(created, true)
          created.on('exit', onWorkerExit)
          created.on('error', onWorkerError)
          detachWorkerLifecycle = () => {
            created.off('exit', onWorkerExit)
            created.off('error', onWorkerError)
          }
          worker = created
          workerReady = false
        }
        active = worker
        // Why unref: an idle warm worker must not keep the process alive at quit.
        active.unref()
      } catch (error) {
        resolve({ ok: false, message: error instanceof Error ? error.message : String(error) })
        return
      }
      let settled = false
      const finish = (result: PluginSourceTranspiled, shouldDiscardWorker: boolean): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timer)
        active.off('message', onMessage)
        active.off('error', onFailure)
        active.off('exit', onFailure)
        if (shouldDiscardWorker) {
          discardWorker(active, true)
        }
        resolve(result)
      }
      const failAfter = (ms: number, message: string): ReturnType<typeof setTimeout> =>
        setTimeout(() => finish({ ok: false, message, transient: true }, true), ms)
      const startBudget = (): ReturnType<typeof setTimeout> =>
        failAfter(
          budgetMs,
          `took over the ${budgetMs} ms transpile budget; split it into smaller modules`
        )
      let timer = workerReady
        ? startBudget()
        : failAfter(
            WORKER_BOOT_BUDGET_MS,
            `the transpiler did not start within ${WORKER_BOOT_BUDGET_MS} ms`
          )
      const onMessage = (message: PluginSourceTranspileWorkerMessage): void => {
        if ('ready' in message) {
          workerReady = true
          clearTimeout(timer)
          timer = startBudget()
        } else if (message.id === request.id) {
          finish(message.result, false)
        }
      }
      const onFailure = (error?: unknown): void =>
        finish(
          {
            ok: false,
            message: `the transpiler stopped: ${error instanceof Error ? error.message : String(error)}`,
            transient: true
          },
          true
        )
      active.on('message', onMessage)
      active.on('error', onFailure)
      active.on('exit', onFailure)
      try {
        active.postMessage(request)
      } catch (error) {
        onFailure(error)
      }
    })

  return (relativePath, source) => {
    const request = { id: (nextId += 1), relativePath, source }
    pendingCount += 1
    clearIdleTimer()
    const result = queue
      .then(() => runOne(request))
      .finally(() => {
        pendingCount -= 1
        if (pendingCount === 0) {
          scheduleIdleTeardown()
        }
      })
    queue = result.catch(() => {})
    return result
  }
}
