import { spawnProcess } from '@orca/process-host'
import { EventEmitter } from 'node:events'
import { dirname } from 'node:path'
import { PassThrough } from 'node:stream'
import type { Worker } from 'node:worker_threads'
import { RUNTIME_IPC_PIPES } from '#shared/runtime/runtime-ipc-pipes'
import { windowsJobObjectApi } from '../windows/windows-job-object'
import { errorMessage } from '#shared/errors/error-message'
import { desktopAppResourcesPathEnv } from '#shared/runtime/desktop-bun-aot-runtime'
import { deleteEnvKeys } from '#shared/runtime/install-sibling-require'
import { buildOrcaInternalChildArgs } from '#shared/runtime/orcad-internal-child'
import { createBackendParentIpcBridge } from '../backend/backend-ipc-port'
import { createChildProcessWorker } from '../worker-thread-child-process/child-process-worker-factory'
import type {
  RuntimeIpcEvent,
  RuntimeIpcLaunch,
  RuntimeIpcRequest
} from '../worker-thread-child-process/runtime-ipc-server'
import { workerDisabled } from '../worker-thread-child-process/worker-thread-child-process'
import { toWorkerChildError } from '../worker-thread-child-process/worker-thread-child-stdin'
import { inheritedWorkerCompileCacheEnv } from '../worker-threads/worker-compile-cache-env'

export class RuntimeIpcLaunchError extends Error {
  readonly launchThread = 'main' as const
  constructor(
    readonly creationMs: number,
    cause: unknown
  ) {
    super(errorMessage(cause), { cause })
  }
}

export type RuntimeIpcLauncher = { keepThread: boolean; refusals: number }
const MAX_JOB_REFUSALS = 2
let hasJobExport: boolean | undefined
let spareThread: Worker | undefined

function takeThread(keepThread: boolean): Worker {
  if (keepThread && spareThread) {
    const worker = spareThread
    spareThread = undefined
    worker.ref()
    return worker
  }
  const worker = createChildProcessWorker('runtime-ipc')
  const discard = (): void => {
    if (spareThread === worker) {
      spareThread = undefined
    }
  }
  return worker.on('error', discard).once('exit', discard)
}

// Isolate a slow Windows CreateProcess from both Electron main and the shared Git spawner.
class RuntimeIpcChild extends EventEmitter {
  private readonly worker: Worker
  private readonly pending: object[] = []
  private exited = false
  readonly launchThread = 'worker' as const
  readonly stdout = null
  readonly stderr = new PassThrough()
  pid: number | undefined
  creationMs: number | undefined
  connected = true
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null

  constructor(launch: RuntimeIpcLaunch, launcher: RuntimeIpcLauncher) {
    super()
    const worker = takeThread(launcher.keepThread)
    this.worker = worker
    const finish = (): void => {
      if (this.exited) {
        return
      }
      this.exited = true
      this.connected = false
      this.pending.length = 0
      this.emit('exit', this.exitCode)
    }
    // A failed launch or lost worker can exit without reporting a child exit.
    const lost = (): void => {
      this.stderr.end()
      finish()
    }
    const onError = (error: Error): boolean => this.emit('error', error)
    const receive = (event: RuntimeIpcEvent): void => {
      switch (event.type) {
        case 'idle':
          worker.off('exit', lost).off('error', onError).off('message', receive)
          this.stderr.end()
          if (launcher.keepThread && !spareThread && launcher.refusals < MAX_JOB_REFUSALS) {
            spareThread = worker
            worker.unref()
          } else {
            void worker.terminate()
          }
          break
        case 'stderr':
          this.stderr.write(event.chunk, () => {
            if (worker.listenerCount('message', receive)) {
              worker.postMessage({ type: 'read', stream: 'stderr' } satisfies RuntimeIpcRequest)
            }
          })
          break
        case 'spawn':
          launcher.refusals = 0
          this.pid = event.pid
          this.creationMs = event.creationMs
          for (const message of this.pending.splice(0)) {
            this.send(message)
          }
          this.emit('spawn')
          break
        case 'message':
          this.emit('message', event.message)
          if (event.full) {
            worker.postMessage({ type: 'read', stream: 'stdout' } satisfies RuntimeIpcRequest)
          }
          break
        case 'error':
          if (event.jobRefused) {
            launcher.refusals += 1
            console.warn('[runtime-ipc] Windows job refused:', event.error.message)
            if (launcher.keepThread && launcher.refusals >= MAX_JOB_REFUSALS) {
              void spareThread?.terminate()
              spareThread = undefined
            }
          }
          this.emit('error', toWorkerChildError(event.error))
          break
        case 'exit':
          this.creationMs ??= event.creationMs
          this.exitCode = event.code
          this.signalCode = event.signal
          finish()
          break
      }
    }
    worker.once('exit', lost).on('error', onError).on('message', receive)
    worker.postMessage({ type: 'launch', ...launch })
  }

  send(message: object): void {
    if (!this.connected) {
      return
    }
    // Messages posted before the PID arrives wait in order until the worker owns the child.
    if (this.pid === undefined) {
      this.pending.push(message)
    } else {
      this.worker.postMessage({ type: 'send', message } satisfies RuntimeIpcRequest)
    }
  }

  kill(): boolean {
    if (this.exited) {
      return false
    }
    this.connected = false
    this.pending.length = 0
    // A kill queued during spawn runs as soon as the worker owns the child.
    this.worker.postMessage({ type: 'kill' } satisfies RuntimeIpcRequest)
    return true
  }
}

export function launchRuntimeIpcHost(
  program: string,
  entry: 'utility-worker-host-entry' | 'backend-entry',
  launcher: RuntimeIpcLauncher = { keepThread: false, refusals: 0 }
): ReturnType<typeof createBackendParentIpcBridge> {
  const env = {
    ...process.env,
    ...inheritedWorkerCompileCacheEnv(),
    ...desktopAppResourcesPathEnv()
  }
  deleteEnvKeys(env, ['BUN_OPTIONS', 'BUN_BE_BUN'])
  env.BUN_OPTIONS = '--smol'
  const launch: RuntimeIpcLaunch = {
    program,
    args: buildOrcaInternalChildArgs(entry),
    cwd: dirname(program),
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    env
  }
  if (entry === 'utility-worker-host-entry' && process.platform === 'win32' && !workerDisabled()) {
    if (hasJobExport === undefined) {
      hasJobExport = typeof windowsJobObjectApi()?.spawnSuspendedWithJobList === 'function'
      if (!hasJobExport) {
        console.warn(
          '[runtime-ipc] Falling back to main-thread launches: ERR_WINDOWS_JOB_EXPORT_UNAVAILABLE'
        )
      }
    }
    if (hasJobExport && launcher.refusals < MAX_JOB_REFUSALS) {
      launch.args.push(RUNTIME_IPC_PIPES)
      return createBackendParentIpcBridge(new RuntimeIpcChild(launch, launcher))
    }
  }
  const startedAt = performance.now()
  let child
  try {
    child = spawnProcess(launch)
  } catch (error) {
    throw new RuntimeIpcLaunchError(performance.now() - startedAt, error)
  }
  return createBackendParentIpcBridge(child, performance.now() - startedAt)
}
