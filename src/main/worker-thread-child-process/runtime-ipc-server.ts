import { spawnProcess } from '@orca/process-host'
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

export type RuntimeIpcRequest =
  | { type: 'send'; message: object }
  | { type: 'kill' }
  | { type: 'stderr-read' }
export type RuntimeIpcEvent =
  | { type: 'idle' }
  | { type: 'stderr'; chunk: Uint8Array }
  | { type: 'spawn'; pid: number; creationMs: number }
  | { type: 'message'; message: unknown }
  | { type: 'error'; error: WorkerThreadChildErrorPayload }
  | { type: 'exit'; code: number | null; signal: NodeJS.Signals | null; creationMs?: number }

// A ChildProcess and its IPC handle stay on the thread that called spawn.
export function serveRuntimeIpc(port: MessagePort): void {
  let handle: ((request: RuntimeIpcRequest) => void) | undefined
  port.on('message', (request: RuntimeIpcRequest | ({ type: 'launch' } & RuntimeIpcLaunch)) => {
    if (request.type === 'launch') {
      handle ??= launchChild(port, request, () => {
        handle = undefined
        port.postMessage({ type: 'idle' })
      })
    } else {
      handle?.(request)
    }
  })
}

function launchChild(port: MessagePort, launch: RuntimeIpcLaunch, idle: () => void) {
  let activePort: MessagePort | undefined = port
  const post = (event: RuntimeIpcEvent): void => activePort?.postMessage(event)
  const reportError = (error: unknown): void =>
    post({ type: 'error', error: toErrorPayload(error) })
  const spawnStartedAt = performance.now()
  let child
  try {
    child = spawnProcess(launch)
  } catch (error) {
    const creationMs = performance.now() - spawnStartedAt
    reportError(error)
    post({ type: 'exit', code: null, signal: null, creationMs })
    idle()
    return
  }
  const creationMs = performance.now() - spawnStartedAt
  if (child.pid !== undefined) {
    post({ type: 'spawn', pid: child.pid, creationMs })
  }
  const stop = (): void => {
    child.kill()
  }
  process.once('exit', stop)
  boundWorkerChildOutputAfterExit(child)
  child.stderr?.on('error', reportError).on('data', (chunk: Buffer) => {
    post({ type: 'stderr', chunk })
    child.stderr?.pause()
  })
  child.on('error', reportError)
  child.on('message', (message) => post({ type: 'message', message }))
  // A descendant can keep stderr open after the supervised PID is gone.
  child.once('exit', (code, signal) => post({ type: 'exit', code, signal }))
  child.once('close', () => {
    if (child.pid === undefined) {
      post({ type: 'exit', code: null, signal: null, creationMs })
    }
    activePort = undefined
    process.off('exit', stop)
    idle()
  })
  return (request: RuntimeIpcRequest) => {
    if (request.type === 'stderr-read') {
      child.stderr?.resume()
    } else if (request.type === 'kill') {
      stop()
    } else if (child.connected) {
      try {
        child.send(request.message)
      } catch (error) {
        if (child.connected) {
          reportError(error)
        }
      }
    }
  }
}
