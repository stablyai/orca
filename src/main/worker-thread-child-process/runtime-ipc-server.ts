import { spawnProcess } from '@orca/process-host'
import { createRequire } from 'node:module'
import type { MessagePort } from 'node:worker_threads'
import { boundWorkerChildOutputAfterExit } from './worker-thread-bounded-output-drain'
import type { WorkerThreadChildErrorPayload } from './worker-thread-child-process-protocol'
import { toErrorPayload } from './worker-thread-provider-owner-server'

export type RuntimeIpcLaunch = {
  program: string
  args: string[]
  cwd: string
  stdio: ['ignore', 'ignore', 'pipe', 'ipc']
  env: NodeJS.ProcessEnv
}

export type RuntimeIpcStart = { launch: RuntimeIpcLaunch; cleanupAddon: string }
export type RuntimeIpcRequest = { type: 'send'; message: object } | { type: 'kill' }
export type RuntimeIpcEvent =
  | { type: 'spawn'; pid: number }
  | { type: 'message'; message: unknown }
  | { type: 'error'; error: WorkerThreadChildErrorPayload }
  | { type: 'exit'; code: number | null; signal: NodeJS.Signals | null }

// A ChildProcess and its IPC handle stay on the thread that called spawn.
export function serveRuntimeIpc(
  port: MessagePort,
  { launch, cleanupAddon }: RuntimeIpcStart
): void {
  const post = (event: RuntimeIpcEvent): void => port.postMessage(event)
  const reportError = (error: unknown): void =>
    post({ type: 'error', error: toErrorPayload(error) })
  // Load before spawning. A forced worker exit can skip JS exit handlers and
  // destroy the only libuv loop capable of collecting the runtime's status.
  let watch: unknown
  try {
    watch = createRequire(__filename)(cleanupAddon)
  } catch (error) {
    // Unpackaged builds can run without the optional native helpers.
    console.warn('[runtime-ipc] Child cleanup addon unavailable:', error)
  }
  let child
  try {
    child = spawnProcess(launch)
  } catch (error) {
    reportError(error)
    port.close()
    return
  }
  if (child.pid !== undefined) {
    if (typeof watch === 'function') {
      try {
        child.once('exit', watch(child.pid))
      } catch (error) {
        console.warn('[runtime-ipc] Could not register child cleanup:', error)
      }
    }
    post({ type: 'spawn', pid: child.pid })
  }
  const stop = (): void => {
    child.kill()
  }
  process.once('exit', stop)
  boundWorkerChildOutputAfterExit(child)
  child.stderr?.on('error', reportError).pipe(process.stderr, { end: false })
  child.on('error', reportError)
  child.on('message', (message) => post({ type: 'message', message }))
  // A descendant can keep stderr open after the supervised PID is gone.
  child.once('exit', (code, signal) => post({ type: 'exit', code, signal }))
  child.once('close', () => {
    process.off('exit', stop)
    port.close()
  })
  port.on('message', (request: RuntimeIpcRequest) => {
    if (request.type === 'kill') {
      stop()
    } else if (child.connected) {
      child.send(request.message)
    }
  })
}
