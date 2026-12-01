import type { Readable } from 'node:stream'
import type * as RelayProtocol from '../daemon/protocol/daemon-provider-relay-protocol'
import { RelayedProviderHeldOutput, type HeldOutputLine } from './relayed-provider-held-output'
import { awaitRelayCondition } from './relayed-provider-kept-lines'

/**
 * A held replay is handed on in slices of about this much text, yielding between them: the
 * stream hands a slice to its reader in one run, so the slice bounds main's longest run.
 */
const RELEASE_SLICE_CHARS = 64 * 1024

export type ReplayPumpCallbacks = {
  stdout: Readable
  passWhileHeld?: (line: string) => boolean
  heldMaxChars?: number
  heldMaxEntries?: number
  isStoppedOrFrozen: () => boolean
  push: (seq: number | null, line: string | null) => boolean
  advanceDelivered: (seq: number) => void
  onHeldCut?: (through: number) => void
  onTailOverflow?: () => void
  onProgress?: () => void
}

/**
 * Owns the held replay buffer and backpressure-aware release pump:
 * - Pre-release: cuts the oldest half at the held cap so an unopened chat stays bounded.
 * - In-release / tail-reattach: never cuts the front; sheds incoming tail lines once the cap is
 *   reached, drains the buffered prefix cleanly, and signals `onTailOverflow` to reattach from
 *   `pushedSeq`.
 */
export class RelayedProviderReplayPump {
  held: RelayedProviderHeldOutput | null
  private releasing: Promise<void> | null = null
  private waitCleanup: (() => void) | null = null
  private wakeWaiter: (() => void) | null = null
  private resolveRelease: (() => void) | null = null
  tailOverflow = false
  awaitingTailReattach = false
  tailReattachFromSeq = 0
  tailReattachExpectedStart: number | null = null
  private tailReattachArrived: (() => void) | null = null
  private cancelTailWait: (() => void) | null = null

  constructor(private readonly callbacks: ReplayPumpCallbacks) {
    this.held = callbacks.passWhileHeld
      ? new RelayedProviderHeldOutput(callbacks.heldMaxChars, callbacks.heldMaxEntries)
      : null
  }

  get holding(): boolean {
    return this.held !== null
  }

  get active(): boolean {
    return this.releasing !== null
  }

  stdoutClosed(): boolean {
    const { stdout } = this.callbacks
    return stdout.destroyed || stdout.readableEnded
  }

  private stdoutBackpressured(pushOk: boolean): boolean {
    const { stdout } = this.callbacks
    if (stdout.isPaused()) {
      return true
    }
    if (stdout.readableFlowing === null) {
      return false
    }
    return !pushOk || stdout.readableLength >= stdout.readableHighWaterMark
  }

  wake(): void {
    if (this.wakeWaiter && !this.stdoutBackpressured(true)) {
      this.wakeWaiter()
    }
  }

  cancel(): void {
    this.cancelTailWait?.()
    this.waitCleanup?.()
    this.waitCleanup = null
    this.wakeWaiter = null
    this.releasing = null
    const done = this.resolveRelease
    this.resolveRelease = null
    done?.()
  }

  notifyTailEvent(): void {
    this.tailReattachArrived?.()
  }

  /** Returns false if `seq` should be skipped (stale pre-takeover frame or tail-overflowed). */
  acceptDataSeq(seq: number, deliveredSeq: number, resetDelivered: (seq: number) => void): boolean {
    if (this.awaitingTailReattach) {
      const expected = this.tailReattachExpectedStart
      if (expected !== null && deliveredSeq === this.tailReattachFromSeq && seq > expected) {
        return false
      }
      if (seq > this.tailReattachFromSeq && seq <= deliveredSeq) {
        this.held?.discardData()
        this.tailOverflow = false
        resetDelivered(this.tailReattachFromSeq)
        return true
      }
    }
    return !this.tailOverflow && seq > deliveredSeq
  }

  awaitTailReattach(
    attach: RelayProtocol.ProviderRelayAttachResult,
    fromSeq: number,
    timeoutMs: number,
    hasPending: (seq: number) => boolean,
    deliveredSeq: () => number,
    resetDelivered: (seq: number) => void
  ): Promise<void> {
    const expectedStart = Math.max(fromSeq + 1, (attach.truncatedThrough ?? 0) + 1)
    const wantsReplay = attach.replayThroughSeq >= expectedStart
    if (wantsReplay) {
      const first = this.held?.firstDataSeq() ?? null
      if (first !== null && first > expectedStart) {
        this.held?.discardData()
        this.tailOverflow = false
        resetDelivered(fromSeq)
      }
      this.tailReattachExpectedStart = expectedStart
    }
    const ready = (): boolean =>
      this.callbacks.isStoppedOrFrozen() ||
      (attach.pending.every(hasPending) &&
        (!wantsReplay || deliveredSeq() >= attach.replayThroughSeq || this.tailOverflow))
    return awaitRelayCondition(ready, timeoutMs, (onEvent, cancel) => {
      this.tailReattachArrived = onEvent
      this.cancelTailWait = cancel
    })
  }

  reset(): number[] {
    this.cancel()
    this.tailOverflow = false
    this.awaitingTailReattach = false
    this.tailReattachExpectedStart = null
    return this.held?.reset() ?? []
  }

  beginTailReattach(pushedSeq: number): void {
    this.cancel()
    this.tailOverflow = false
    this.awaitingTailReattach = true
    this.tailReattachFromSeq = pushedSeq
    this.tailReattachExpectedStart = null
    this.held = new RelayedProviderHeldOutput(
      this.callbacks.heldMaxChars,
      this.callbacks.heldMaxEntries
    )
  }

  finishTailReattach(): void {
    this.awaitingTailReattach = false
    this.tailReattachExpectedStart = null
  }

  abortStalled(): void {
    this.cancel()
    this.held = null
    this.tailOverflow = false
    this.awaitingTailReattach = false
    this.tailReattachExpectedStart = null
  }

  deliver(seq: number | null, line: string | null): void {
    if (!this.held) {
      if (seq !== null) {
        this.callbacks.advanceDelivered(seq)
      }
      this.callbacks.push(seq, line)
      return
    }
    if (this.releasing || this.awaitingTailReattach) {
      if (this.tailOverflow) {
        return
      }
      // Never pass lines directly during awaitingTailReattach so stale pre-takeover frames cannot leak.
      if (!this.awaitingTailReattach && line !== null && this.callbacks.passWhileHeld?.(line)) {
        if (!this.held.canHold(0)) {
          this.tailOverflow = true
          return
        }
        if (seq !== null) {
          this.callbacks.advanceDelivered(seq)
        }
        this.callbacks.push(null, line)
        this.held.hold(seq, '', false)
        return
      }
      const text = line ?? ''
      if (!this.held.canHold(text.length)) {
        this.tailOverflow = true
        return
      }
      if (seq !== null) {
        this.callbacks.advanceDelivered(seq)
      }
      this.held.hold(seq, text, false)
      return
    }
    if (seq !== null) {
      this.callbacks.advanceDelivered(seq)
    }
    if (line !== null && this.callbacks.passWhileHeld?.(line)) {
      this.callbacks.push(null, line)
      this.held.hold(seq, '', false)
    } else {
      const cutThrough = this.held.hold(seq, line ?? '', true)
      if (cutThrough !== null) {
        this.callbacks.onHeldCut?.(cutThrough)
      }
    }
  }

  release(): Promise<void> {
    if (!this.held || this.callbacks.isStoppedOrFrozen()) {
      return Promise.resolve()
    }
    if (this.releasing) {
      return this.releasing
    }
    const { promise, resolve } = Promise.withResolvers<void>()
    this.releasing = promise
    this.resolveRelease = resolve
    const finish = () => this.cancel()
    const waitForResume = () => {
      const { stdout } = this.callbacks
      const cleanup = () => {
        stdout.off('resume', onWake)
        stdout.off('close', onWake)
        stdout.off('end', onWake)
        this.waitCleanup = null
        this.wakeWaiter = null
      }
      const onWake = () => {
        cleanup()
        if (this.callbacks.isStoppedOrFrozen()) {
          finish()
          return
        }
        const timer = setImmediate(slice)
        this.waitCleanup = () => clearImmediate(timer)
      }
      this.waitCleanup = cleanup
      this.wakeWaiter = onWake
      stdout.once('resume', onWake)
      stdout.once('close', onWake)
      stdout.once('end', onWake)
    }
    const slice = () => {
      this.waitCleanup = null
      this.wakeWaiter = null
      if (this.callbacks.isStoppedOrFrozen()) {
        finish()
        return
      }
      if (this.stdoutClosed()) {
        this.held = null
        this.tailOverflow = false
        finish()
        return
      }
      if (!this.held) {
        finish()
        return
      }
      if (this.held.more && this.stdoutBackpressured(true)) {
        waitForResume()
        return
      }
      let chars = 0
      let pushedAny = false
      for (
        let entry: HeldOutputLine | undefined = this.held.next();
        entry;
        entry = this.held.next()
      ) {
        const pushOk = this.callbacks.push(entry.seq, entry.line)
        pushedAny = true
        chars += entry.line.length + 1
        if (this.callbacks.isStoppedOrFrozen()) {
          finish()
          return
        }
        if (this.stdoutClosed()) {
          this.held = null
          this.tailOverflow = false
          finish()
          return
        }
        if (this.held.more && this.stdoutBackpressured(pushOk)) {
          if (pushedAny) {
            this.callbacks.onProgress?.()
          }
          waitForResume()
          return
        }
        if (chars >= RELEASE_SLICE_CHARS && this.held.more) {
          if (pushedAny) {
            this.callbacks.onProgress?.()
          }
          const timer = setImmediate(slice)
          this.waitCleanup = () => clearImmediate(timer)
          return
        }
      }
      if (pushedAny) {
        this.callbacks.onProgress?.()
      }
      if (this.tailOverflow) {
        finish()
        this.callbacks.onTailOverflow?.()
        return
      }
      this.held = null
      finish()
    }
    slice()
    return promise
  }
}
