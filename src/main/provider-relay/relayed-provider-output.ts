import type { Readable } from 'node:stream'
import { setImmediate as waitForImmediate } from 'node:timers/promises'
import {
  DaemonConnectionLostError,
  DaemonProtocolError,
  DaemonRequestTimeoutError
} from '../daemon/protocol/daemon-errors'
import type * as RelayProtocol from '../daemon/protocol/daemon-provider-relay-protocol'
import { RelayedProviderHeldOutput } from './relayed-provider-held-output'
import { RelayedProviderConsumption } from './relayed-provider-consumption'
import { RelayedProviderAckQueue, scheduleOwnAck } from './relayed-provider-ack-queue'
import { RelayedProviderDeliveredRequests } from './relayed-provider-delivered-requests'
import {
  RelayedProviderAckCursor,
  type RelayedProviderAckOptions
} from './relayed-provider-ack-cursor'
import { RelayedProviderKeptLines, relayHandOffWaitMs } from './relayed-provider-kept-lines'
import type { RelayedProviderContinuation } from './relayed-provider-continuation'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'

export type { ProviderRelayAckFloor } from './relayed-provider-ack-cursor'

type OutputOptions = RelayedProviderAckOptions & {
  stdout: Readable
  replayPending?: () => boolean
  onAck?: () => void
  /** Holds output until `release()`, except the lines this lets through (answers to new requests). */
  passWhileHeld?: (line: string) => boolean
  /** Held output past its cap was let go through `through`: what follows may continue cut items. */
  onHeldCut?: (through: number) => void
}

/**
 * A relay's output cursor: lines in seq order onto stdout, each request once, and acks that only
 * cover what the consumer was handed and the journal holds.
 */
export class RelayedProviderOutput {
  /** The agent's answer to the first client's `initialize`, when the relay was reattached. */
  initializeLine: string | null = null
  readonly kept = new RelayedProviderKeptLines()
  /** Highest data seq handed on or held; spool lines at or below it are already seen. */
  private deliveredSeq = 0
  /** Highest data seq actually handed on; the next attach and every ack start here. */
  private pushedSeq = 0
  private readonly cursor = new RelayedProviderAckCursor()
  /** Requests already handed on; an attach forgets those the daemon no longer holds. */
  readonly deliveredPending = new RelayedProviderDeliveredRequests()
  /** Until the slices of a held replay reach the end, it stays held. */
  private held: RelayedProviderHeldOutput | null
  private releasing: Promise<void> | null = null
  /** Set when a replay may start inside an open item: items cut by that move to continuation rows. */
  private continuation: RelayedProviderContinuation | null = null
  private readonly consumption = new RelayedProviderConsumption(() => {
    const taken = this.consumption.upTo(this.pushedSeq)
    if (this.cursor.onTaken(taken)) {
      this.scheduleAck(this.cursor.reachedAsk(taken))
    }
  })
  /** The hook the stream's record reader calls (`claim`, then `taken` per record). */
  readonly recordTaking = this.consumption.taking
  private cancelAck: (() => void) | null = null
  private retryTicks = 0
  private ackEpoch = new AbortController()
  private readonly acks = new RelayedProviderAckQueue((save, signal) => this.ackNow(save, signal))
  private durabilityFailed = false
  private stopped = false

  constructor(private readonly options: OutputOptions) {
    this.held = options.passWhileHeld ? new RelayedProviderHeldOutput() : null
    options.ackFloor?.wake?.(() => this.scheduleAck())
  }

  /** Where the next attach starts: lines held but never handed on come again. */
  restartAt(fromSeq?: number): number {
    this.pauseAcks()
    this.kept.cancelPreamble()
    if (!this.stopped && !this.durabilityFailed) {
      this.ackEpoch = new AbortController()
    }
    this.cursor.restart(fromSeq, this.pushedSeq)
    if (fromSeq !== undefined) {
      this.pushedSeq = fromSeq
      this.consumption.reset(fromSeq)
    }
    for (const seq of this.held?.reset() ?? []) {
      this.deliveredPending.delete(seq)
    }
    this.kept.clear()
    this.deliveredSeq = this.pushedSeq
    return this.pushedSeq
  }

  line(event: RelayProtocol.ProviderRelayDataEvent['event'], seq: number, line: string): void {
    if (this.stopped) {
      return
    }
    if (event === 'relayInitialize') {
      this.initializeLine = line
      this.kept.preambleArrived()
      return
    }
    // A fresh spawn's re-sent kept lines after a dropped stream are never read, so never held.
    if (event === 'relayKept') {
      return this.kept.take(this.holding, seq, line)
    }
    if (event === 'relayPending') {
      if (!this.deliveredPending.has(seq)) {
        this.deliveredPending.add(seq)
        if (this.held) {
          this.held.holdRequest(seq, line)
        } else {
          this.push(null, line)
        }
      }
      this.kept.preambleArrived()
      return
    }
    if (seq <= this.deliveredSeq) {
      return
    }
    this.deliver(seq, this.deliveredPending.has(seq) ? null : line)
  }

  awaitPreamble(attach: RelayProtocol.ProviderRelayAttachResult, timeoutMs: number, kept = false) {
    return this.kept.awaitPreamble(
      attach,
      timeoutMs,
      kept,
      () => this.initializeLine !== null,
      (seq) => this.deliveredPending.has(seq)
    )
  }

  /** The replay may start inside an open item; set before release. */
  continueWith(continuation: RelayedProviderContinuation | null): void {
    this.continuation = continuation
  }

  /** Everything through `seq` (all handed on) was released, acked and given up by the daemon. */
  ackedThrough = (seq = this.pushedSeq): boolean =>
    this.held === null && this.cursor.ackedThrough(seq)

  /** Output waits for the chat to be ready (`release()`). */
  get holding(): boolean {
    return this.held !== null
  }

  /** Hands held output on in order, in slices; settles once nothing is held. */
  release(): Promise<void> {
    if (!this.held || this.releasing) {
      return this.releasing ?? Promise.resolve()
    }
    const { promise, resolve } = Promise.withResolvers<void>()
    this.releasing = promise
    this.held.drain(
      (seq, line) => this.push(seq, line),
      () => {
        this.held = null
        this.releasing = null
        this.scheduleAck()
        resolve()
      }
    )
    return promise
  }

  /** Acks everything handed on now, after its durability barrier; `force` saves live text first. */
  settle(force: boolean | 'exit' = false, askedThrough = this.deliveredSeq): Promise<void> {
    const { signal } = this.ackEpoch
    if (signal.aborted) {
      return Promise.resolve()
    }
    if (force) {
      this.cursor.ask(askedThrough, force === 'exit')
    }
    this.clearAckTimer()
    return this.acks.ack(false, signal)
  }

  /** Before a hand-off: streamed text is saved first, so the last ack covers every line handed on
   *  (a cut item isn't kept whole, so a replay of a line the journal holds would show it twice). */
  async flush(waitMs = relayHandOffWaitMs()): Promise<void> {
    const { signal } = this.ackEpoch
    if (signal.aborted) {
      return
    }
    // A reader paused by its sink takes its buffered lines once that drains; they count too.
    await this.allTaken(waitMs, signal)
    if (signal.aborted) {
      return
    }
    this.clearAckTimer()
    await this.acks.ack(true, signal)
    // A release that ack learned of is recorded now (lines since are saved first): acks stop next.
    if (!signal.aborted && this.cursor.pendingCut) {
      return this.acks.ack(true, signal)
    }
  }

  /** Settles once the stream's reader took every line handed on, or after `waitMs` regardless. */
  allTaken(waitMs: number, signal?: AbortSignal): Promise<void> {
    return withTimeout(this.consumption.allTaken(signal), waitMs, undefined)
  }

  /** No more acks: the relay was handed off. */
  stop(): void {
    this.stopped = true
    this.kept.cancelPreamble()
    this.pauseAcks()
  }

  cancelReplayRetry(): void {
    if (this.retryTicks) {
      this.clearAckTimer()
      this.retryTicks = 0
    }
  }

  pauseAcks(): void {
    this.retryTicks = 0
    this.ackEpoch.abort()
    this.clearAckTimer()
  }

  /** Retires earlier acks before the hand-off's final flush of the same attachment. */
  beginHandOff(): void {
    if (!this.ackEpoch.signal.aborted) {
      this.pauseAcks()
      this.ackEpoch = new AbortController()
    }
  }

  /** `seq` null is a held request (not a spool position); `line` null only advances the cursor. */
  private deliver(seq: number, line: string | null): void {
    this.deliveredSeq = seq
    if (!this.held) {
      this.push(seq, line)
      return
    }
    if (line !== null && this.options.passWhileHeld?.(line)) {
      // Handed on now, but the cursor waits behind the held lines before it.
      this.push(null, line)
      this.held.hold(seq, '', false)
    } else {
      const cutThrough = this.held.hold(seq, line ?? '', !this.releasing)
      if (cutThrough !== null) {
        this.options.onHeldCut?.(cutThrough)
      }
    }
  }

  private push(seq: number | null, given: string | null): void {
    let line = given
    // The floor reads each line as it is handed on: acks only ever cover what was.
    if (line && seq !== null) {
      const lines = this.continuation?.lines(seq, line, this.options.ackFloor) ?? [line]
      this.continuation = this.continuation?.done ? null : this.continuation
      // None: a line the journal saved already, so only the cursor moves.
      line = lines.pop() ?? null
      // Lines a continuation adds before this one go out ahead of it, under its seq.
      for (const added of lines) {
        this.options.ackFloor?.observe(seq, added)
        // Counted before it is handed on: a flowing reader takes it inside push.
        this.consumption.pushed(true, this.pushedSeq)
        this.options.stdout.push(`${added}\n`)
      }
      if (line !== null) {
        this.options.ackFloor?.observe(seq, line)
      }
    }
    if (seq !== null && seq > this.pushedSeq) {
      this.pushedSeq = seq
      this.scheduleAck()
    }
    // The reader makes no record of a blank line, so it counts as the cursor alone.
    this.consumption.pushed(line !== null && /\S/.test(line), this.pushedSeq)
    if (line) {
      this.options.stdout.push(`${line}\n`)
    }
  }

  /** `now`: the daemon asked for this ack and may have paused the agent, so it skips the cadence. */
  scheduleAck(now = false): void {
    const { signal } = this.ackEpoch
    if (
      (this.cancelAck && !now) ||
      signal.aborted ||
      this.options.canScheduleAck?.() === false ||
      !this.cursor.needsAck(this.pushedSeq)
    ) {
      return
    }
    const schedule = () => {
      this.cancelAck = this.options.scheduleAck?.(run) ?? scheduleOwnAck(run)
    }
    let ticks = now ? 1 : this.retryTicks || 1
    const run = () => {
      if (signal.aborted) {
        return
      }
      if (--ticks > 0) {
        return schedule()
      }
      this.cancelAck = null
      void this.acks.ack(this.options.replayPending?.() === true, signal)
    }
    if (now) {
      this.clearAckTimer()
      return run()
    }
    schedule()
  }

  private clearAckTimer(): void {
    this.cancelAck?.()
    this.cancelAck = null
  }

  private async ackNow(save: boolean, signal: AbortSignal): Promise<void> {
    if (signal.aborted) {
      return
    }
    try {
      const { ackFloor } = this.options
      // A held replay can be received before its chat is ready; the daemon spools it.
      const hold = this.cursor.forced && !ackFloor?.keepsHeldReplay
      const heldFrom = hold ? (this.held?.firstAfter(this.cursor.releasedThrough) ?? null) : null
      const consumed = this.consumption.upTo(this.pushedSeq)
      const keepHeldFrom =
        heldFrom === null
          ? null
          : Math.max(this.cursor.releasedThrough + 1, Math.min(heldFrom, consumed + 1))
      const target = Math.max(consumed, heldFrom === null ? 0 : this.deliveredSeq)
      const ack = this.cursor.plan(target, keepHeldFrom, save, ackFloor)
      if (!ack) {
        return
      }
      // Wait one turn so records just parsed reach the journal before its barrier is taken.
      await waitForImmediate(undefined, { signal })
      if (signal.aborted) {
        return
      }
      // Only lines taken before the barrier: a release during it hands on lines it doesn't cover.
      const taken = this.consumption.upTo(this.pushedSeq)
      const forceSave = ack.ask !== null || save || this.cursor.forced
      let durable: boolean
      try {
        durable = (await this.options.durable?.(forceSave)) !== false
      } catch {
        // A rejected journal barrier has its own failure path.
        if (!signal.aborted) {
          this.durabilityFailed = true
          this.pauseAcks()
        }
        return
      }
      if (signal.aborted || (!durable && (ack.keepFrom === null || ack.names))) {
        return
      }
      const flags = this.cursor.flags(ack, durable, forceSave, taken, ackFloor)
      if (signal.aborted) {
        return
      }
      const reply = await this.options.ack(target, ack.keepFrom ?? undefined, flags, signal)
      if (signal.aborted) {
        return
      }
      this.retryTicks = 0
      this.cursor.applied(ack, reply, durable, ackFloor)
      this.options.onAck?.()
      if (this.cursor.pendingCut) {
        this.scheduleAck()
      }
    } catch (error) {
      if (signal.aborted) {
        return
      }
      if (
        error instanceof DaemonRequestTimeoutError ||
        error instanceof DaemonConnectionLostError
      ) {
        if (this.options.replayPending?.()) {
          this.retryTicks = Math.min(8, this.retryTicks * 2 || 1)
          this.scheduleAck()
        }
      } else if (error instanceof DaemonProtocolError) {
        this.pauseAcks()
      }
    }
  }
}
