import { detachInheritedReadable, type ProviderChild } from '../../provider-process/provider-child'
import type { ProviderRelayFailure } from '../protocol/daemon-provider-relay-protocol'
import { waitAtMost } from './provider-relay-bounded-wait'
import { ProviderRelayLineReader } from './provider-relay-line-reader'
import type { ProviderRelayOptions } from './provider-relay-options'

/** Quiet, unpaused flush window after root exit before detaching an inherited stdout pipe. */
export const RELAY_POST_EXIT_FLUSH_MS = 250
/** Maximum post-exit drain time before an inherited stdout pipe must detach. */
export const RELAY_POST_EXIT_FLUSH_MAX_MS = 5_000
/** Bound on draining unread stdout and sending `relayExit` before removing a closed relay. */
export const RELAY_CLOSE_DRAIN_WAIT_MS = 5_000
/** Max extra bytes admitted past the spool cap while draining an exited agent's stdout on close. */
export const RELAY_CLOSE_DRAIN_MAX_BYTES = 2 * 1024 * 1024

type StdoutPipeOptions = {
  child: ProviderChild
  spillPath: string
  lineSpillBytes?: number
  flushMs?: number
  isLive: () => boolean
  isPendingFull: () => boolean
  isCloseDrainFull: () => boolean
  onLine: (line: string, bytes: number) => void
  onLargeLine: (bytes: number) => void
  onFailed: (reason: ProviderRelayFailure) => void
  onEnded: () => void
  onBusyChanged: () => void
}

type RelayPipeCallbacks = Pick<
  StdoutPipeOptions,
  | 'isLive'
  | 'isPendingFull'
  | 'isCloseDrainFull'
  | 'onLine'
  | 'onFailed'
  | 'onEnded'
  | 'onBusyChanged'
>

/**
 * Owns a relayed agent's stdout pipe and line reader: applies backpressure, separates root exit
 * from inherited stdout EOF with a bounded post-exit flush (confirmed after libuv's poll phase via
 * `setImmediate`), and detaches without closing the pipe so surviving descendants never EPIPE.
 */
export class ProviderRelayStdoutPipe {
  static forRelay(
    options: ProviderRelayOptions,
    callbacks: RelayPipeCallbacks
  ): ProviderRelayStdoutPipe {
    return new ProviderRelayStdoutPipe({
      child: options.managed.child,
      spillPath: `${options.spoolPath}.line`,
      lineSpillBytes: options.lineSpillBytes,
      flushMs: options.postExitFlushMs,
      onLargeLine: (bytes) =>
        options.log?.('relay-large-line', { relayId: options.relayId, bytes }),
      ...callbacks
    })
  }
  private readonly lines: ProviderRelayLineReader
  private busy = false
  private spoolPaused = false
  private closeDrainWaiters = 0
  private detached = false
  private readingPaused = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private confirm: ReturnType<typeof setImmediate> | null = null
  private postExitDeadlineAt: number | null = null
  private readonly flushMs: number
  private readonly waiters = new Set<() => void>()

  constructor(private readonly options: StdoutPipeOptions) {
    this.flushMs = options.flushMs ?? RELAY_POST_EXIT_FLUSH_MS
    this.lines = new ProviderRelayLineReader({
      spillPath: options.spillPath,
      onLine: options.onLine,
      onBusy: (busy) => {
        this.busy = busy
        options.onBusyChanged()
      },
      ...(options.lineSpillBytes ? { spillBytes: options.lineSpillBytes } : {}),
      onLargeLine: options.onLargeLine,
      onFailed: options.onFailed
    })
    const { stdout } = options.child
    stdout.on('data', this.onData)
    stdout.once('end', this.onEnd)
    stdout.on('error', this.onError)
  }

  /** Tracks spool memory/file pressure and syncs stdout pause/flush state. */
  setSpoolPaused(paused: boolean): void {
    this.spoolPaused = paused
    this.syncReading()
  }

  /** Syncs pause/resume and post-exit flush state with current backpressure and root liveness. */
  syncReading(): void {
    const paused = this.isPaused()
    if (paused !== this.readingPaused) {
      this.readingPaused = paused
      if (!this.detached) {
        const { stdout } = this.options.child
        void (paused ? stdout.pause() : stdout.resume())
      }
    }
    if (!this.options.isLive()) {
      this.postExitDeadlineAt ??= Date.now() + RELAY_POST_EXIT_FLUSH_MAX_MS
      if (paused) {
        if (Date.now() < this.postExitDeadlineAt) {
          this.cancelFlush()
        } else if (this.timer === null && this.confirm === null) {
          this.scheduleFlush()
        }
      } else if (this.timer === null && this.confirm === null) {
        this.scheduleFlush()
      }
    }
  }

  /** Detaches without closing the pipe; leaves it open, unref'd, and draining for descendants. */
  detach(): void {
    if (this.detached) {
      return
    }
    this.detached = true
    this.cancelFlush()
    const { child } = this.options
    child.stdout.off('data', this.onData)
    child.stdout.off('end', this.onEnd)
    child.stdout.off('error', this.onError)
    detachInheritedReadable(child.stdout)
    child.detachInheritedStream?.('stdout')
  }

  dispose(): Promise<void> {
    this.detach()
    return this.lines.dispose()
  }

  /** Notifies any `waitUntil` callers that exit/attachment state changed. */
  notifyState(): void {
    for (const waiter of this.waiters) {
      waiter()
    }
  }

  /** Waits up to `waitMs` until `ready()` holds, removing the waiter on completion or timeout. */
  async waitUntil(ready: () => boolean, waitMs = RELAY_CLOSE_DRAIN_WAIT_MS): Promise<void> {
    if (ready()) {
      return
    }
    let check: (() => void) | null = null
    try {
      await waitAtMost(
        new Promise<void>((resolve) => {
          check = () => {
            if (ready()) {
              if (check) {
                this.waiters.delete(check)
              }
              resolve()
            }
          }
          this.waiters.add(check)
          check()
        }),
        waitMs
      )
    } finally {
      if (check) {
        this.waiters.delete(check)
      }
    }
  }

  /** Waits up to `waitMs` until `ready()` holds, restoring normal spool pressure on exit/timeout. */
  async drainForClose(ready: () => boolean, waitMs = RELAY_CLOSE_DRAIN_WAIT_MS): Promise<boolean> {
    if (ready()) {
      return true
    }
    this.closeDrainWaiters += 1
    this.syncReading()
    try {
      await this.waitUntil(ready, waitMs)
      return ready()
    } finally {
      this.closeDrainWaiters -= 1
      this.syncReading()
    }
  }

  private isPaused(): boolean {
    const spoolBackpressured =
      this.spoolPaused && (this.closeDrainWaiters === 0 || this.options.isCloseDrainFull())
    return this.busy || spoolBackpressured || this.options.isPendingFull()
  }

  private readonly onData = (chunk: Buffer): void => {
    if (this.detached) {
      return
    }
    this.lines.push(chunk)
    // Reset post-exit flush while trailing bytes arrive.
    if (!this.options.isLive()) {
      this.scheduleFlush()
    }
  }

  private readonly onEnd = (): void => {
    this.finish()
  }

  private readonly onError = (): void => {
    if (this.detached) {
      return
    }
    this.detach()
    this.options.onFailed('line-unreadable')
    void this.lines.dispose().then(() => this.options.onEnded())
  }

  private finish(): void {
    if (this.detached) {
      return
    }
    this.detach()
    void this.lines.end().then(() => this.options.onEnded())
  }

  private scheduleFlush(): void {
    this.cancelFlush()
    if (this.detached || this.options.isLive()) {
      return
    }
    const deadlineRemaining =
      this.postExitDeadlineAt === null ? null : this.postExitDeadlineAt - Date.now()
    if (this.isPaused() && (deadlineRemaining === null || deadlineRemaining > 0)) {
      return
    }
    const { stdout } = this.options.child
    if (stdout.destroyed || stdout.readableEnded) {
      this.finish()
      return
    }
    this.timer = setTimeout(
      () => {
        this.timer = null
        // Defer past libuv's poll phase so bytes already buffered in the OS pipe arrive first.
        this.confirm = setImmediate(() => {
          this.confirm = null
          this.settleFlush()
        })
        this.confirm.unref?.()
      },
      deadlineRemaining === null
        ? this.flushMs
        : Math.min(this.flushMs, Math.max(0, deadlineRemaining))
    )
    this.timer.unref?.()
  }

  private cancelFlush(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (this.confirm !== null) {
      clearImmediate(this.confirm)
      this.confirm = null
    }
  }

  private settleFlush(): void {
    if (this.detached || this.options.isLive()) {
      return
    }
    if (
      this.isPaused() &&
      (this.postExitDeadlineAt === null || Date.now() < this.postExitDeadlineAt)
    ) {
      return
    }
    if (this.postExitDeadlineAt !== null && Date.now() >= this.postExitDeadlineAt) {
      this.finish()
      return
    }
    const { stdout } = this.options.child
    if (stdout.destroyed || stdout.readableEnded) {
      this.finish()
      return
    }
    if (
      (typeof stdout.readableLength === 'number' && stdout.readableLength > 0) ||
      stdout.readableFlowing === false
    ) {
      this.scheduleFlush()
      return
    }
    this.finish()
  }
}
