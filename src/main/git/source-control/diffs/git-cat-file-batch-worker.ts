import type { ResolvedCommand } from '../../command-runner/host-routing/wsl-command-resolution'
import { endAbandonedWorkerChild } from '../../command-runner/process-capture/spawned-command-tree-kill'
import { isAbandonedWorkerChildError } from '../../../worker-thread-child-process/worker-thread-child-process'
import { GitCatFileBatchParser, type BatchBlobOutcome } from './git-cat-file-batch-framing'
import {
  forceKillBatchChild,
  spawnBatchChild,
  type BatchChildProcess
} from './git-cat-file-batch-process'

export type { BatchBlobOutcome }

type PendingEntry = {
  spec: string
  maxBytes: number
  signal?: AbortSignal
  onAbort?: () => void
  timeoutTimer?: ReturnType<typeof setTimeout>
  resolve: (outcome: BatchBlobOutcome) => void
}

const REQUEST_TIMEOUT_MS = 15_000
// On Windows, close shortly after a burst drains (inside Git's ~71ms mingw_unlink retry window) so mmap'd packs never block gc/repack.
const IDLE_CLOSE_MS = process.platform === 'win32' ? 25 : 5_000
const MAX_WORKER_LIFETIME_MS = process.platform === 'win32' ? 10_000 : 60_000
const GRACEFUL_EXIT_MS = 500

export class GitCatFileBatchWorker {
  private readonly child: BatchChildProcess
  private readonly ownedPosixGroup: boolean
  private readonly queue: PendingEntry[] = []
  private readonly parser = new GitCatFileBatchParser()
  private readonly closedDeferred = Promise.withResolvers<void>()
  private readonly createdAtMs = performance.now()
  private active: PendingEntry | null = null
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private disposed = false
  private gracefulClosing = false
  private closedSettled = false
  private killPromise: Promise<void> | null = null
  private lastUsedAtMs = performance.now()
  readonly mutableStamp: string | null
  readonly mutableStampCapturedAtMs: number

  constructor(
    command: ResolvedCommand,
    env: NodeJS.ProcessEnv | undefined,
    mutableStamp: string | null,
    mutableStampCapturedAtMs: number,
    private readonly onEvict: () => void,
    private readonly onProcessClosed: () => void
  ) {
    this.mutableStamp = mutableStamp
    this.mutableStampCapturedAtMs = mutableStampCapturedAtMs
    const spawned = spawnBatchChild(command, env)
    this.child = spawned.child
    this.ownedPosixGroup = spawned.ownedPosixGroup

    this.child.stdout?.on('data', (chunk: Buffer | string) =>
      this.onStdoutData(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    )
    const onUnexpectedEnd = (): void => {
      if (!this.gracefulClosing) {
        void this.failAndDispose()
      }
    }
    this.child.stdout?.on('end', onUnexpectedEnd)
    this.child.stdout?.on('error', () => void this.failAndDispose())
    // Drain stderr so the OS pipe buffer can never stall the worker.
    this.child.stderr?.on('data', () => {})
    this.child.stderr?.on('error', () => void this.failAndDispose())
    this.child.stdin?.on('error', onUnexpectedEnd)
    this.child.on('error', (error: unknown) => this.handleChildError(error))
    this.child.on('exit', onUnexpectedEnd)
    this.child.on('close', () => {
      onUnexpectedEnd()
      this.markProcessClosed()
    })
    this.armIdleTimer()
  }

  private handleChildError(error: unknown): void {
    if (isAbandonedWorkerChildError(error)) {
      this.markDisposedState()
      // Prove abandoned Windows worker-child termination before dropping it from liveWorkers.
      endAbandonedWorkerChild(
        this.child,
        undefined,
        () => this.markProcessClosed(),
        false,
        this.ownedPosixGroup
      )
      return
    }
    void this.failAndDispose(true).finally(() => {
      if (!this.child.pid || this.child.exitCode !== null || this.child.signalCode !== null) {
        this.markProcessClosed()
      }
    })
  }

  private markDisposedState(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.clearIdleTimer()
    this.onEvict()
    this.resolveAllFallback()
  }

  get closed(): Promise<void> {
    return this.closedDeferred.promise
  }

  get isDisposed(): boolean {
    return this.disposed
  }

  get isExpired(): boolean {
    return performance.now() - this.createdAtMs >= MAX_WORKER_LIFETIME_MS
  }

  get isIdle(): boolean {
    return !this.disposed && this.active === null && this.queue.length === 0
  }

  get lastUsedMs(): number {
    return this.lastUsedAtMs
  }

  request(spec: string, maxBytes: number, signal?: AbortSignal): Promise<BatchBlobOutcome> {
    if (this.disposed || signal?.aborted) {
      return Promise.resolve({ kind: 'fallback' })
    }
    this.lastUsedAtMs = performance.now()
    this.clearIdleTimer()
    return new Promise<BatchBlobOutcome>((resolve) => {
      const entry: PendingEntry = { spec, maxBytes, signal, resolve }
      if (signal) {
        const onAbort = (): void => this.handleEntryAbort(entry)
        entry.onAbort = onAbort
        signal.addEventListener('abort', onAbort, { once: true })
      }
      this.queue.push(entry)
      this.pumpNext()
    })
  }

  closeGracefully(): void {
    if (this.disposed) {
      return
    }
    this.gracefulClosing = true
    this.markDisposedState()
    try {
      this.child.stdin?.end()
    } catch {
      // Stdin may already be closed.
    }
    const grace = setTimeout(() => void this.forceKill(false), GRACEFUL_EXIT_MS)
    grace.unref?.()
    void this.closed.finally(() => clearTimeout(grace))
  }

  terminateNow(): Promise<void> {
    this.markDisposedState()
    void this.forceKill(false)
    return this.closed
  }

  forceKillSync(): void {
    this.markDisposedState()
    void this.forceKill(true)
  }

  private markProcessClosed(): void {
    if (this.closedSettled) {
      return
    }
    this.closedSettled = true
    this.onProcessClosed()
    this.closedDeferred.resolve()
  }

  private pumpNext(): void {
    if (this.disposed || this.active !== null) {
      return
    }
    const next = this.queue.shift()
    if (!next) {
      if (this.isExpired) {
        this.closeGracefully()
        return
      }
      this.armIdleTimer()
      return
    }
    if (next.signal?.aborted) {
      this.finishEntry(next, { kind: 'fallback' })
      this.pumpNext()
      return
    }
    this.active = next
    next.timeoutTimer = setTimeout(() => {
      if (this.active === next) {
        this.failAndDispose()
      }
    }, REQUEST_TIMEOUT_MS)
    next.timeoutTimer.unref?.()
    if (!this.child.stdin) {
      this.failAndDispose()
      return
    }
    try {
      this.child.stdin.write(`${next.spec}\n`)
    } catch {
      this.failAndDispose()
    }
  }

  private onStdoutData(chunk: Buffer): void {
    if (this.disposed) {
      return
    }
    if (this.active === null) {
      if (chunk.length > 0) {
        this.failAndDispose()
      }
      return
    }
    this.parser.push(chunk)
    // Strictly stop-and-wait: only one request is in flight, so any bytes past its frame are desynced output.
    const step = this.parser.step(this.active.maxBytes)
    if (step.kind === 'need-more') {
      return
    }
    if (step.kind === 'desync') {
      this.failAndDispose()
      return
    }
    const done = this.active
    this.active = null
    this.finishEntry(done, step.outcome)
    if (step.kind === 'too-large-abort' || this.parser.hasBufferedBytes) {
      this.failAndDispose()
      return
    }
    this.pumpNext()
  }

  private handleEntryAbort(entry: PendingEntry): void {
    const idx = this.queue.indexOf(entry)
    if (idx !== -1) {
      this.queue.splice(idx, 1)
      this.finishEntry(entry, { kind: 'fallback' })
      return
    }
    if (this.active === entry) {
      this.failAndDispose()
    }
  }

  private finishEntry(entry: PendingEntry, outcome: BatchBlobOutcome): void {
    if (entry.timeoutTimer) {
      clearTimeout(entry.timeoutTimer)
      entry.timeoutTimer = undefined
    }
    if (entry.signal && entry.onAbort) {
      entry.signal.removeEventListener('abort', entry.onAbort)
      entry.onAbort = undefined
    }
    entry.resolve(outcome)
  }

  private resolveAllFallback(): void {
    if (this.active) {
      const done = this.active
      this.active = null
      this.finishEntry(done, { kind: 'fallback' })
    }
    while (this.queue.length > 0) {
      const entry = this.queue.shift()
      if (entry) {
        this.finishEntry(entry, { kind: 'fallback' })
      }
    }
    this.parser.reset()
  }

  private failAndDispose(forceOnGraceful = false): Promise<void> {
    if (this.disposed) {
      return forceOnGraceful || !this.gracefulClosing
        ? this.forceKill(false)
        : (this.killPromise ?? Promise.resolve())
    }
    this.markDisposedState()
    return this.forceKill(false)
  }

  private forceKill(syncOnly: boolean): Promise<void> {
    if (syncOnly) {
      return forceKillBatchChild(this.child, this.ownedPosixGroup, true)
    }
    this.killPromise ??= forceKillBatchChild(this.child, this.ownedPosixGroup, false)
    return this.killPromise
  }

  private armIdleTimer(): void {
    this.clearIdleTimer()
    if (this.disposed) {
      return
    }
    this.idleTimer = setTimeout(() => {
      if (this.isIdle) {
        this.closeGracefully()
      }
    }, IDLE_CLOSE_MS)
    this.idleTimer.unref?.()
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }
}
