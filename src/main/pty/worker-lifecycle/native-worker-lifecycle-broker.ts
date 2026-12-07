import type {
  WorkerLifecycleNativeEvent as NativeEvent,
  WorkerLifecycleNativeRequest,
  WorkerLifecycleNativeResult,
  WorkerLifecycleProcessPin,
  WorkerLifecycleRegistered as Registered
} from './worker-lifecycle-native-protocol'
export type {
  WorkerLifecycleNativeRequest,
  WorkerLifecycleNativeResult,
  WorkerLifecycleProcessPin
} from './worker-lifecycle-native-protocol'
import { spawnProcess } from '@orca/process-host'
import { mkdtemp, lstat, rmdir } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { encodeNdjson } from '../../../shared/json-stream/main-process-ndjson-framer'
import { observeWorkerLifecycleNativeOutput } from './worker-lifecycle-native-output'
import { createWorkerLifecycleBrokerShutdown } from './worker-lifecycle-broker-shutdown'
import { createWorkerLifecycleBrokerAuthentication } from './worker-lifecycle-broker-authentication'

const FRAME_LIMIT = 64 * 1024
const TOTAL_LIMIT = 16 * 1024 * 1024

/** Called by the process that owns the fresh PTY, never by a proxy for another owner. */
export async function startWorkerLifecycleBroker(options: {
  executable: string
  /** An application-owned directory outside the worker's writable workspace and tmp roots. */
  socketRoot: string
  masterFd: number
  signal: AbortSignal
  onRequest(
    request: WorkerLifecycleNativeRequest,
    signal: AbortSignal
  ): Promise<WorkerLifecycleNativeResult>
  onAuthenticated(codex: WorkerLifecycleProcessPin): Promise<void>
  beforeDirectoryCleanup(): Promise<boolean>
  onClosed(): void
}) {
  if (
    process.platform !== 'darwin' ||
    !isAbsolute(options.executable) ||
    !isAbsolute(options.socketRoot) ||
    !Number.isSafeInteger(options.masterFd) ||
    options.masterFd < 0 ||
    options.signal.aborted
  ) {
    throw new Error('Worker lifecycle transport is unavailable.')
  }
  const directory = await mkdtemp(join(options.socketRoot, '.wl-'))
  const socketPath = join(directory, 's')
  if (Buffer.byteLength(socketPath) >= 104) {
    await rmdir(directory)
    throw new Error('Worker lifecycle socket path is too long.')
  }
  const directoryIdentity = await lstat(directory)
  let child: ReturnType<typeof spawnProcess>
  try {
    if (options.signal.aborted) {
      throw new Error('Worker lifecycle startup was cancelled.')
    }
    child = spawnProcess({
      program: options.executable,
      args: ['--broker', socketPath],
      env: {},
      stdio: ['pipe', 'pipe', 'pipe', options.masterFd]
    })
  } catch (error) {
    await rmdir(directory)
    throw error
  }
  const abort = new AbortController()
  const shutdownChild = createWorkerLifecycleBrokerShutdown(child)
  let closed = false
  let active = false
  let registered = false
  const authentication = createWorkerLifecycleBrokerAuthentication({
    isClosed: () => closed,
    close,
    onAuthenticated: options.onAuthenticated
  })
  let readyPin: WorkerLifecycleProcessPin | undefined
  let counter = 0
  let requests = 0
  let sentBytes = 0
  let inFlight = false
  let command:
    | {
        id: string
        type: NativeEvent['type']
        resolve(event: NativeEvent): void
        reject(error: Error): void
        timer: ReturnType<typeof setTimeout>
      }
    | undefined
  const failure = () => new Error('Worker lifecycle native transport closed or changed identity.')
  const ready = Promise.withResolvers<WorkerLifecycleProcessPin>()
  const readyTimer = setTimeout(() => close(), 10_000)
  const lifetimeTimer = setTimeout(() => close(), 8 * 60 * 60 * 1000)
  lifetimeTimer.unref()
  const stopped = Promise.withResolvers<boolean>()
  const cleanup = async (): Promise<boolean> => {
    if (!(await options.beforeDirectoryCleanup())) {
      return false
    }
    // The native binder removes its own socket. Crashed, unproven names are never swept.
    const current = await lstat(directory).catch(() => null)
    if (current?.dev === directoryIdentity.dev && current.ino === directoryIdentity.ino) {
      await rmdir(directory)
      return true
    }
    return false
  }
  function close() {
    if (closed) {
      return
    }
    closed = true
    active = false
    clearTimeout(readyTimer)
    clearTimeout(lifetimeTimer)
    options.signal.removeEventListener('abort', close)
    abort.abort()
    ready.reject(failure())
    if (command) {
      clearTimeout(command.timer)
      command.reject(failure())
      command = undefined
    }
    shutdownChild()
    try {
      options.onClosed()
    } catch {
      // Revocation observers cannot prevent private-pipe and directory cleanup.
    }
  }
  function write(value: unknown) {
    if (closed || !child.stdin) {
      throw failure()
    }
    const line = encodeNdjson(value)
    const size = Buffer.byteLength(line)
    sentBytes += size
    if (size > FRAME_LIMIT || sentBytes > TOTAL_LIMIT || child.stdin.writableLength > FRAME_LIMIT) {
      close()
      throw failure()
    }
    child.stdin.write(line)
  }
  function control(
    type: 'register' | 'activate',
    expected: 'registered' | 'activated',
    data: Record<string, unknown> = {}
  ) {
    if (closed || command) {
      return Promise.reject(failure())
    }
    const id = `c${++counter}`
    return new Promise<NativeEvent>((resolve, reject) => {
      command = { id, type: expected, resolve, reject, timer: setTimeout(close, 10_000) }
      try {
        write({ type, id, ...data })
      } catch {
        close()
      }
    })
  }
  observeWorkerLifecycleNativeOutput(
    child,
    (message) => {
      if (closed) {
        return
      }
      if (message.type === 'ready') {
        if (readyPin || message.pid !== child.pid) {
          close()
          return
        }
        readyPin = { pid: message.pid, version: message.version }
        clearTimeout(readyTimer)
        ready.resolve(readyPin)
      } else if (!readyPin) {
        close()
      } else if (message.type === 'authenticated') {
        if (!registered) {
          close()
          return
        }
        authentication.receive({ pid: message.codexPid, version: message.codexVersion })
      } else if (message.type === 'request') {
        if (!active || !authentication.completed || inFlight || ++requests > 1024) {
          close()
          return
        }
        inFlight = true
        const timer = setTimeout(close, 110_000)
        void Promise.resolve()
          .then(() => {
            if (closed) {
              throw failure()
            }
            return options.onRequest(message, abort.signal)
          })
          .then((result) => {
            if (closed) {
              return
            }
            if (
              typeof result?.ok !== 'boolean' ||
              Buffer.byteLength(JSON.stringify(result)) > 63 * 1024
            ) {
              throw failure()
            }
            write({ type: 'response', id: message.id, result })
          })
          .catch(close)
          .finally(() => {
            clearTimeout(timer)
            inFlight = false
          })
      } else if (command && message.id === command.id && message.type === command.type) {
        const pending = command
        command = undefined
        if (message.type === 'registered') {
          registered = true
        }
        if (message.type === 'activated') {
          active = true
        }
        clearTimeout(pending.timer)
        pending.resolve(message)
      } else {
        close()
      }
    },
    close
  )
  child.once('error', close)
  child.once('exit', close)
  child.once('close', () => {
    close()
    void cleanup().then(stopped.resolve, () => stopped.resolve(false))
  })
  options.signal.addEventListener('abort', close, { once: true })
  if (options.signal.aborted) {
    close()
  }
  try {
    const broker = await ready.promise
    const socketIdentity = await lstat(socketPath)
    if (closed || !socketIdentity.isSocket()) {
      throw failure()
    }
    return {
      broker,
      socketPath,
      stopped: stopped.promise,
      async register(input: {
        anchorMode: 'shell' | 'login'
        anchorPid: number
        shellPid: number
        codexNativePath: string
        launcherPaths: string[]
      }): Promise<Registered> {
        if (registered || active) {
          throw failure()
        }
        const reply = await control('register', 'registered', input)
        if (
          reply.type !== 'registered' ||
          reply.anchorMode !== input.anchorMode ||
          reply.anchorPid !== input.anchorPid ||
          reply.shellPid !== input.shellPid
        ) {
          close()
          throw failure()
        }
        return reply
      },
      async activate() {
        if (!registered || !authentication.completed || active) {
          throw failure()
        }
        await control('activate', 'activated')
      },
      assertAuthenticated() {
        if (closed || !registered || !authentication.completed) {
          throw failure()
        }
      },
      assertActive() {
        if (closed || !active || !authentication.completed) {
          throw failure()
        }
      },
      close
    }
  } catch (error) {
    close()
    await stopped.promise
    throw error
  }
}
