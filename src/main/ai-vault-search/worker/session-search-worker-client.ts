import { recordRelayedSpan } from '../../observability/tracer'
import { existsSync } from 'node:fs'
import { sanitizeCrashReportString } from '../../../shared/crash-reporting/crash-report-redaction'
import { errorMessage } from '../../../shared/errors/error-message'
import { unrefTimer } from '../../../shared/timers/unref-timer'
import { LazyWorkerThreadHost } from '../../worker-threads/lazy-worker-thread-host'
import { spawnWorkerThread } from '../../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../worker-threads/worker-thread-entry-path'
import type { WorkerThreadFactory } from '../../worker-threads/worker-thread-transport'
import type { SearchWorkerCommand, SearchWorkerResponse } from './session-search-worker-protocol'

export function sessionSearchWorkerFactory(options: { reader?: boolean } = {}) {
  const path = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    'session-search-worker-entry.js'
  )
  if (!existsSync(path)) {
    throw new Error('session-search-worker-entry.js is missing from this Orca installation')
  }
  return spawnWorkerThread(path, {
    name: 'orca-session-search',
    resourceLimits: {
      maxYoungGenerationSizeMb: 2,
      maxOldGenerationSizeMb: options.reader ? 64 : 192
    }
  })
}

export class SessionSearchOperationError extends Error {}

const MAX_PENDING_REQUESTS = 1024
const STARTUP_FAILURE =
  'Session search worker could not start. Check the Orca logs on the search host for [session-search].'

type PendingCall = { resolve(value: SearchWorkerResponse): void; reject(error: Error): void }

/** Why: a failed port invalidates every staged handle; none can resume on a replacement. */
export class SessionSearchWorkerClient {
  private nextId = 0
  private readonly pending = new Map<number, PendingCall>()
  // Writer commands wait for room instead of failing, so a burst can't stop the writer.
  private readonly held: { command: SearchWorkerCommand; call: PendingCall }[] = []
  private readonly host: LazyWorkerThreadHost<SearchWorkerResponse>
  private retirement = Promise.resolve()
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private idleRetired = false
  private receivedReply = false
  epoch = 0

  constructor(
    private readonly onChange: (value: SearchWorkerResponse) => void = () => undefined,
    factory?: WorkerThreadFactory,
    private readonly holdWhenFull = false,
    private readonly idleTeardownMs = 0,
    reader = false
  ) {
    let reportedStartupFailure = false
    const reportStartupFailure = (error: unknown) => {
      if (!reportedStartupFailure) {
        reportedStartupFailure = true
        console.warn(
          '[session-search] Worker failed to start:',
          sanitizeCrashReportString(errorMessage(error))
        )
      }
    }
    this.host = new LazyWorkerThreadHost({
      factory: factory ?? (() => sessionSearchWorkerFactory({ reader })),
      idleTeardownMs: 0,
      awaitRetirement: true,
      isIdle: () => this.pending.size === 0 && this.held.length === 0,
      onMessage: (value) => {
        if (value.trace) {
          recordRelayedSpan(value.trace)
          return
        }
        this.onChange(value)
        const call = this.pending.get(value.id)
        if (!call) {
          return
        }
        this.receivedReply = true
        this.pending.delete(value.id)
        this.postHeld()
        if (this.idleTeardownMs > 0 && this.pending.size === 0 && this.held.length === 0) {
          this.scheduleIdleTeardown()
        }
        if (value.error && !value.failure) {
          call.reject(new SessionSearchOperationError(value.error))
        } else {
          call.resolve(value)
        }
      },
      onError: (error) => {
        // Module loading can fail asynchronously after the worker constructor returns.
        if (!this.receivedReply) {
          reportStartupFailure(error)
          this.stop(new Error(STARTUP_FAILURE))
          return
        }
        this.stop(error)
      },
      onExit: () => this.stop(new Error('Session search worker exited')),
      onUnavailable: reportStartupFailure
    })
  }
  get retiring(): boolean {
    return this.host.isRetiring
  }
  get retiredFromIdle(): boolean {
    return this.idleRetired && this.host.isRetiring
  }
  get busy(): boolean {
    return this.pending.size > 0 || this.held.length > 0
  }
  async retired(): Promise<void> {
    await this.retirement
  }
  request(command: SearchWorkerCommand): Promise<SearchWorkerResponse> {
    if (this.holdWhenFull && (this.held.length || this.pending.size >= MAX_PENDING_REQUESTS)) {
      return new Promise((resolve, reject) =>
        this.held.push({ command, call: { resolve, reject } })
      )
    }
    if (this.pending.size >= MAX_PENDING_REQUESTS) {
      return Promise.reject(new Error('Session search worker queue is full'))
    }
    return new Promise((resolve, reject) => this.post(command, { resolve, reject }))
  }
  private postHeld(): void {
    while (this.held.length && this.pending.size < MAX_PENDING_REQUESTS) {
      const next = this.held.shift()!
      this.post(next.command, next.call)
    }
  }
  private post(command: SearchWorkerCommand, call: PendingCall): void {
    this.clearIdleTimer()
    this.idleRetired = false
    const worker = this.host.ensure()
    if (!worker) {
      const message = this.host.isRetiring
        ? 'The previous session search worker is still exiting. Retry the search in a moment.'
        : STARTUP_FAILURE
      call.reject(new Error(message))
      return
    }
    const id = ++this.nextId
    this.pending.set(id, call)
    try {
      worker.postMessage({ id, command })
    } catch (error) {
      this.stop(error instanceof Error ? error : new Error('Session search transfer failed'))
    }
  }
  private scheduleIdleTeardown(): void {
    this.clearIdleTimer()
    const timer = setTimeout(() => {
      this.idleTimer = null
      if (this.pending.size === 0 && this.held.length === 0) {
        this.stop(new Error('Session search worker retired after idle'), true)
      }
    }, this.idleTeardownMs)
    unrefTimer(timer)
    this.idleTimer = timer
  }
  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }
  stop(error = new Error('Session search read cancelled'), fromIdle = false): void {
    this.clearIdleTimer()
    this.receivedReply = false
    this.idleRetired = fromIdle
    this.epoch++
    for (const call of this.pending.values()) {
      call.reject(error)
    }
    this.pending.clear()
    for (const { call } of this.held.splice(0)) {
      call.reject(error)
    }
    this.host.destroy()
    this.retirement = this.host.retired()
  }
}
