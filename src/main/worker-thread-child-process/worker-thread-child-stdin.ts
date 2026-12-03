import { EventEmitter } from 'node:events'
import type {
  WorkerThreadChildErrorPayload,
  WorkerThreadChildEvent,
  WorkerThreadChildRequest
} from './worker-thread-child-process-protocol'

// Node reports a negative errno as the exit code of a child that never started.
const SPAWN_FAILED_EXIT_CODE = -1

/** False when the child is no longer reachable through a live worker. */
export type SendWorkerChildRequest = (request: WorkerThreadChildRequest) => boolean

/** Error code for a child whose worker died: its pipes closed with the worker, but no close event will arrive. */
export const WORKER_CHILD_ABANDONED_CODE = 'ERR_ORCA_WORKER_CHILD_ABANDONED'

export function isAbandonedWorkerChildError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error
    ? error.code === WORKER_CHILD_ABANDONED_CODE
    : false
}

function stdinLostError(message: string): Error {
  return Object.assign(new Error(message), { code: 'ERR_STREAM_DESTROYED' })
}

export function toWorkerChildError(payload: WorkerThreadChildErrorPayload): Error {
  const { message, ...fields } = payload
  return Object.assign(new Error(message), fields)
}

/** The worker forwards stdin pipe failures as child errors; a capture leaves those to the exit status, as main's stdin end does. */
export function isWorkerChildStdinWriteError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'syscall' in error
    ? error.syscall === 'write'
    : false
}

/** Stdin pipe failures reach its 'error' listeners, as on a native pipe; without one they surface as child 'error' events. */
export class WorkerThreadChildStdin extends EventEmitter {
  private nextAck = 1
  private readonly unwritten = new Map<number, (error?: Error) => void>()
  private lost: Error | null = null

  constructor(
    private readonly id: number,
    private readonly send: SendWorkerChildRequest
  ) {
    super()
  }

  /** `onWritten` runs with the native write's result, or with an error once the write never can complete. */
  write(data: string | Uint8Array, onWritten?: (error?: Error) => void): boolean {
    if (onWritten && this.lost) {
      onWritten(this.lost)
      return true
    }
    const ack = onWritten ? this.nextAck++ : undefined
    if (ack !== undefined && onWritten) {
      this.unwritten.set(ack, onWritten)
    }
    if (!this.send({ type: 'stdin-write', id: this.id, data, ...(ack ? { ack } : {}) })) {
      this.failWrites(stdinLostError('The process worker is gone'))
    }
    return true
  }

  written(ack: number, error?: WorkerThreadChildErrorPayload): void {
    const onWritten = this.unwritten.get(ack)
    this.unwritten.delete(ack)
    onWritten?.(error ? toWorkerChildError(error) : undefined)
  }

  /** The child or its worker is gone: no pending write can complete, and later ones fail at once. */
  failWrites(error: Error): void {
    this.lost ??= error
    const pending = [...this.unwritten.values()]
    this.unwritten.clear()
    for (const onWritten of pending) {
      onWritten(this.lost)
    }
  }

  end(data?: string | Uint8Array): void {
    if (data !== undefined && data.length > 0) {
      this.write(data)
    }
    this.send({ type: 'stdin-end', id: this.id })
  }
}

/** Main-thread stand-in for a piped ChildProcess whose real process lives on the worker. */
export class WorkerThreadChildProcess extends EventEmitter {
  ownedGroupStopping = false
  ownedGroupTerminated = false
  ownedGroupStopUnverified = false
  /** Set by a consumer that returns output credit through creditOutput once its own reader has room. */
  manualOutputCredit = false
  spawnOutcomeUnverified = false
  closed = false
  pid: number | undefined = undefined
  /** Windows creation time captured on the worker thread immediately after spawn while the child handle is open; null means capture failed despite native support. */
  creationTimeMs: number | null | undefined = undefined
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  readonly stdin: WorkerThreadChildStdin
  readonly stdout = new EventEmitter()
  readonly stderr = new EventEmitter()

  constructor(
    readonly id: number,
    private readonly send: SendWorkerChildRequest
  ) {
    super()
    this.stdin = new WorkerThreadChildStdin(id, send)
  }

  kill(signal?: NodeJS.Signals): boolean {
    if (this.closed) {
      return false
    }
    const exited = this.exitCode !== null || this.signalCode !== null
    // After exit the worker still retires pipes a descendant may hold, as execFile's kill does.
    return this.send({ type: 'kill', id: this.id, signal }) && !exited
  }

  /** The reader is done with one stream, or both; later output stays on the worker instead of crossing to this thread. */
  discardOutput(stream?: 'stdout' | 'stderr'): void {
    if (!this.closed) {
      this.send({ type: 'discard-output', id: this.id, ...(stream ? { stream } : {}) })
    }
  }

  /** Withdraws a launch the worker has not started yet; no effect once it has. */
  cancelPendingSpawn(): void {
    if (!this.closed && this.pid === undefined) {
      this.send({ type: 'cancel-spawn', id: this.id })
    }
  }

  /** Lets the worker read this many more output bytes from the child. */
  creditOutput(stream: 'stdout' | 'stderr', bytes: number): void {
    if (bytes > 0) {
      this.send({ type: 'output-consumed', id: this.id, stream, bytes })
    }
  }

  stopOwnedGroup(): boolean {
    this.ownedGroupStopping = true
    return this.send({ type: 'stop-owned-group', id: this.id })
  }

  receive(
    event: Exclude<
      WorkerThreadChildEvent,
      { type: 'ready' | 'provider-owner-spawned' | 'provider-owner-exit' | 'provider-owner-error' }
    >
  ): void {
    switch (event.type) {
      case 'group-terminated':
        this.ownedGroupTerminated = true
        this.emit('group-terminated')
        return
      case 'group-stop-unverified':
        this.ownedGroupStopUnverified = true
        this.emit('group-stop-unverified')
        return
      case 'spawn':
        this.pid = event.pid
        this.creationTimeMs = event.creationTimeMs
        this.emit('spawn')
        return
      case 'stdout':
      case 'stderr':
        try {
          this[event.type].emit(
            'data',
            Buffer.from(event.chunk.buffer, event.chunk.byteOffset, event.chunk.byteLength)
          )
        } finally {
          if (!this.manualOutputCredit) {
            this.creditOutput(event.type, event.chunk.byteLength)
          }
        }
        return
      case 'output-end':
        this[event.stream].emit('end')
        return
      case 'stdin-written':
        this.stdin.written(event.ack, event.error)
        return
      case 'error':
        if (isAbandonedWorkerChildError(event.error)) {
          this.stdin.failWrites(toWorkerChildError(event.error))
        }
        if (isWorkerChildStdinWriteError(event.error) && this.stdin.listenerCount('error') > 0) {
          this.stdin.emit('error', toWorkerChildError(event.error))
          return
        }
        this.emitErrorIfObserved(event.error)
        return
      case 'spawn-error':
        this.emit('group-terminated')
        this.emitErrorIfObserved(event.error)
        this.receive({ type: 'exit', id: this.id, code: SPAWN_FAILED_EXIT_CODE, signal: null })
        this.receive({ type: 'close', id: this.id, code: SPAWN_FAILED_EXIT_CODE, signal: null })
        return
      case 'exit':
        this.exitCode = event.code
        this.signalCode = event.signal
        this.emit('exit', event.code, event.signal)
        return
      case 'close':
        this.closed = true
        this.stdin.failWrites(stdinLostError('The process closed before taking this write'))
        this.emit('close', event.code, event.signal)
    }
  }

  // Ignore unobserved late errors after caller detach or EventEmitter would throw fatally into main.
  private emitErrorIfObserved(payload: WorkerThreadChildErrorPayload): void {
    if (this.listenerCount('error') > 0) {
      this.emit('error', toWorkerChildError(payload))
    }
  }
}
