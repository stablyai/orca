import { spawnProcess } from '@orca/process-host'
import { createRuntimePipeTransport, RUNTIME_IPC_PIPES } from '#shared/runtime/runtime-ipc-pipes'
import type { WindowsKillOnCloseJob } from '../windows/windows-kill-on-close-job'
import { isMarkedAsUntransferable, type MessagePort } from 'node:worker_threads'
import { boundWorkerChildOutputAfterExit } from './worker-thread-bounded-output-drain'
import type { WorkerThreadChildErrorPayload } from './worker-thread-child-process-protocol'
import { toErrorPayload } from './worker-thread-provider-owner-server'

const REPLY_WINDOW_CHARS = 8 * 2 ** 20
// A reply piece is 32 Mi characters of JSON text and escaping at most doubles it.
const MAX_LINE_CHARS = 2 * 32 * 2 ** 20 + 64 * 1024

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
  | { type: 'read'; stream: 'stdout' | 'stderr' }
export type RuntimeIpcEvent =
  | { type: 'idle' }
  | { type: 'stderr'; chunk: Uint8Array }
  | { type: 'spawn'; pid: number; creationMs: number }
  | { type: 'message'; message: unknown; full?: boolean }
  | { type: 'error'; error: WorkerThreadChildErrorPayload; jobRefused?: boolean }
  | { type: 'exit'; code: number | null; signal: NodeJS.Signals | null; creationMs?: number }

// Keep the kill-on-close handle rooted across launches for the life of this thread.
let job: WindowsKillOnCloseJob | null = null

// A ChildProcess and its IPC handle stay on the thread that called spawn.
export async function serveRuntimeIpc(port: MessagePort): Promise<void> {
  const { WindowsKillOnCloseJob } = await import('../windows/windows-kill-on-close-job.js')
  let handle: ((request: RuntimeIpcRequest) => void) | undefined
  port.on('message', (request: RuntimeIpcRequest | ({ type: 'launch' } & RuntimeIpcLaunch)) => {
    if (request.type === 'launch') {
      handle ??= launchChild(port, request, WindowsKillOnCloseJob.create, () => {
        handle = undefined
        port.postMessage({ type: 'idle' })
      })
    } else {
      handle?.(request)
    }
  })
}

function launchChild(
  port: MessagePort,
  launch: RuntimeIpcLaunch,
  createJob: typeof WindowsKillOnCloseJob.create,
  idle: () => void
) {
  let activePort: MessagePort | undefined = port
  const post = (event: RuntimeIpcEvent): void => activePort?.postMessage(event)
  const reportError = (error: unknown): void =>
    post({ type: 'error', error: toErrorPayload(error) })
  const pipes = launch.args.includes(RUNTIME_IPC_PIPES)
  const spawnStartedAt = performance.now()
  let child
  try {
    if (pipes) {
      job ??= createJob()
      if (!job) {
        throw new Error('ERR_WINDOWS_JOB_CREATE_FAILED')
      }
      child = job.spawnContained({ ...launch, stdio: ['pipe', 'pipe', 'pipe'] })
    } else {
      child = spawnProcess(launch)
    }
  } catch (error) {
    const creationMs = performance.now() - spawnStartedAt
    const failure = toErrorPayload(error)
    post({
      type: 'error',
      error: failure,
      jobRefused: pipes && failure.code !== 'ENOENT'
    })
    post({ type: 'exit', code: null, signal: null, creationMs })
    idle()
    return
  }
  const creationMs = performance.now() - spawnStartedAt
  if (child.pid !== undefined) {
    post({ type: 'spawn', pid: child.pid, creationMs })
  }
  let stopped = false
  let exitTimer: NodeJS.Timeout | undefined
  const stop = (): void => {
    clearTimeout(exitTimer)
    if (!stopped) {
      stopped = true
      child.kill()
    }
  }
  process.once('exit', stop)
  boundWorkerChildOutputAfterExit(child)
  const fail = (error?: Error): void => {
    if (!stopped) {
      if (error) {
        reportError(error)
      }
      stop()
    }
  }
  // Windows can close the pipes before reporting the helper's own exit code.
  const awaitExit = (error?: Error): void => {
    if (!stopped && !exitTimer) {
      exitTimer = setTimeout(stop, 1_000)
      if (error) {
        reportError(error)
      }
    }
  }
  child.stderr?.on('error', pipes ? awaitExit : reportError).on('data', (chunk: Buffer) => {
    const buffer = chunk.buffer
    // Socket reads normally own their buffer. Pooled buffers must stay on this thread.
    if (pipes && buffer instanceof ArrayBuffer && !isMarkedAsUntransferable(buffer)) {
      activePort?.postMessage({ type: 'stderr', chunk } satisfies RuntimeIpcEvent, [buffer])
    } else {
      post({ type: 'stderr', chunk })
    }
    child.stderr?.pause()
  })
  const receive = (message: unknown): void => post({ type: 'message', message })
  const transport =
    pipes && child.stdout && child.stdin
      ? createRuntimePipeTransport(child.stdout, child.stdin, awaitExit, MAX_LINE_CHARS)
      : undefined
  child.on('error', pipes ? fail : reportError)
  let exited = false
  if (transport) {
    transport.on('disconnect', (error?: Error) => (error ? fail(error) : awaitExit()))
    let posted = 0
    transport.on('message', (message, lineChars) => {
      posted += lineChars
      if (!exited && posted >= REPLY_WINDOW_CHARS) {
        posted = 0
        child.stdout?.pause()
        post({ type: 'message', message, full: true })
      } else {
        receive(message)
      }
    })
  } else {
    child.on('message', receive)
  }
  // A descendant can keep stderr open after the supervised PID is gone.
  child.once('exit', (code, signal) => {
    exited = true
    child.stdout?.resume()
    stopped = true
    clearTimeout(exitTimer)
    const reportExit = (): void => post({ type: 'exit', code, signal })
    // Exit closes the reply ports. Drain buffered frames before close returns the thread to idle.
    if (pipes && child.stdout && !child.stdout.closed) {
      child.stdout.prependOnceListener('close', reportExit)
    } else {
      reportExit()
    }
  })
  child.once('close', () => {
    clearTimeout(exitTimer)
    if (child.pid === undefined) {
      post({ type: 'exit', code: null, signal: null, creationMs })
    }
    activePort = undefined
    process.off('exit', stop)
    idle()
  })
  return (request: RuntimeIpcRequest) => {
    if (request.type === 'read') {
      child[request.stream]?.resume()
    } else if (request.type === 'kill') {
      stop()
    } else if (transport && !stopped) {
      transport.send(request.message)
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
