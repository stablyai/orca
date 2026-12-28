import { spawnProcess } from '@orca/process-host'
import { EventEmitter } from 'node:events'
import { dirname } from 'node:path'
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

// Isolate a slow Windows CreateProcess from both Electron main and the shared Git spawner.
// The thread owns exactly one IPC channel and retires with its runtime.
class RuntimeIpcChild extends EventEmitter {
  private readonly worker = createChildProcessWorker('runtime-ipc')
  private readonly pending: object[] = []
  private exited = false
  readonly launchThread = 'worker' as const
  readonly stdout = null
  readonly stderr = this.worker.stderr
  pid: number | undefined
  connected = true
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null

  constructor(launch: RuntimeIpcLaunch) {
    super()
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
    this.worker.once('exit', finish)
    this.worker.on('message', (event: RuntimeIpcEvent) => {
      switch (event.type) {
        case 'spawn':
          this.pid = event.pid
          for (const message of this.pending.splice(0)) {
            this.send(message)
          }
          this.emit('spawn')
          break
        case 'message':
          this.emit('message', event.message)
          break
        case 'error':
          this.emit('error', toWorkerChildError(event.error))
          break
        case 'exit':
          this.worker.off('exit', finish)
          this.exitCode = event.code
          this.signalCode = event.signal
          finish()
          break
      }
    })
    this.worker.on('error', (error) => this.emit('error', error))
    this.worker.postMessage(launch)
  }

  get launchPending(): boolean {
    return !this.exited && this.pid === undefined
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
  entry: 'utility-worker-host-entry' | 'backend-entry'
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
  return createBackendParentIpcBridge(
    process.platform === 'win32' && !workerDisabled()
      ? new RuntimeIpcChild(launch)
      : spawnProcess(launch)
  )
}
