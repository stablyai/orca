import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import {
  isAbandonedWorkerChildError,
  type WorkerThreadChildProcess
} from './worker-thread-child-process'

/** Adapts a worker-thread child stand-in to the full piped ChildProcess surface used by ACP probes. */
export function wrapWorkerThreadChildAsPipedChildProcess(
  workerChild: WorkerThreadChildProcess
): ChildProcessWithoutNullStreams & {
  readonly ready: Promise<void>
  readonly numericIdentityRetired: boolean
} {
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const stdin = new Writable({
    write(chunk, _encoding, callback) {
      if (workerChild.closed) {
        callback(new Error('Worker child process is closed'))
        return
      }
      const data =
        Buffer.isBuffer(chunk) || chunk instanceof Uint8Array ? chunk : Buffer.from(String(chunk))
      workerChild.stdin.write(data)
      callback()
    },
    final(callback) {
      if (!workerChild.closed) {
        workerChild.stdin.end()
      }
      callback()
    }
  })

  workerChild.stdin.on('error', (error: Error) => {
    if (!stdin.destroyed) {
      stdin.destroy(error)
    }
  })
  workerChild.stdout.on('data', (chunk: Buffer) => {
    if (!stdout.destroyed && !stdout.writableEnded) {
      stdout.write(chunk)
    }
  })
  workerChild.stderr.on('data', (chunk: Buffer) => {
    if (!stderr.destroyed && !stderr.writableEnded) {
      stderr.write(chunk)
    }
  })

  let killed = false
  let abandoned = false
  let readySettled = false
  const { promise: ready, resolve: resolveReady } = Promise.withResolvers<void>()
  const settleReady = (): void => {
    if (!readySettled) {
      readySettled = true
      resolveReady()
    }
  }
  const endStreams = (): void => {
    if (!stdout.writableEnded) {
      stdout.end()
    }
    if (!stderr.writableEnded) {
      stderr.end()
    }
    if (!stdin.destroyed && !stdin.writableEnded) {
      stdin.destroy()
    }
  }

  const adapter = new EventEmitter()
  Object.defineProperties(adapter, {
    stdin: { value: stdin, writable: true, configurable: true, enumerable: true },
    stdout: { value: stdout, writable: true, configurable: true, enumerable: true },
    stderr: { value: stderr, writable: true, configurable: true, enumerable: true },
    stdio: { value: [stdin, stdout, stderr], enumerable: true },
    connected: { value: false, enumerable: true },
    ready: { value: ready, enumerable: true },
    pid: { get: () => workerChild.pid, enumerable: true },
    exitCode: { get: () => workerChild.exitCode, enumerable: true },
    signalCode: { get: () => workerChild.signalCode, enumerable: true },
    numericIdentityRetired: { get: () => abandoned, enumerable: true },
    killed: { get: () => killed, enumerable: true },
    kill: {
      value(signal?: NodeJS.Signals): boolean {
        const delivered = workerChild.kill(signal)
        if (delivered) {
          killed = true
        }
        return delivered
      }
    }
  })

  workerChild.on('spawn', () => {
    settleReady()
    adapter.emit('spawn')
  })
  workerChild.on('error', (error: Error) => {
    settleReady()
    if (isAbandonedWorkerChildError(error)) {
      abandoned = true
      endStreams()
    }
    if (adapter.listenerCount('error') > 0) {
      adapter.emit('error', error)
    }
  })
  workerChild.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
    adapter.emit('exit', code, signal)
  })
  workerChild.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
    settleReady()
    endStreams()
    adapter.emit('close', code, signal)
  })

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: adapter exposes the ChildProcessWithoutNullStreams pipes, getters, kill(), and lifecycle events used by provider processes.
  return adapter as unknown as ChildProcessWithoutNullStreams & {
    readonly ready: Promise<void>
    readonly numericIdentityRetired: boolean
  }
}
