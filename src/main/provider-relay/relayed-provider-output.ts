import type * as RelayProtocol from '../daemon/protocol/daemon-provider-relay-protocol'
import { RelayedProviderHeldOutput } from './relayed-provider-held-output'
import { RelayedProviderConsumption } from './relayed-provider-consumption'
import {
  awaitRelayCondition,
  ownAckTimer,
  RelayedProviderAckQueue,
  runRelayAck,
  type ProviderRelayAckFloor,
  type RelayAckCursor,
  type RelayedProviderOutputOptions
} from './relayed-provider-ack-queue'
import { RelayedProviderDeliveredRequests } from './relayed-provider-delivered-requests'
import { RelayedProviderKeptLines, relayHandOffWaitMs } from './relayed-provider-kept-lines'
import {
  EMPTY_CONTINUATION_SIZES,
  type RelayedProviderContinuation
} from './relayed-provider-continuation'
import { startHeldReplayPump, type ReplayPumpHandle } from './relayed-provider-replay-pump'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'

export type { ProviderRelayAckFloor }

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
  private readonly ackCursor: RelayAckCursor = {
    ackedSeq: 0,
    savedSeq: 0,
    keptFrom: null,
    releasedThrough: 0,
    askedThrough: 0,
    pendingCut: false
  }
  /** Requests already handed on; an attach forgets those the daemon no longer holds. */
  readonly deliveredPending = new RelayedProviderDeliveredRequests()
  private preambleArrived: (() => void) | null = null
  /** Until the slices of a held replay reach the end, it stays held. */
  private held: RelayedProviderHeldOutput | null
  private pump: ReplayPumpHandle | null = null
  /** Set when a replay may start inside an open item: items cut by that move to continuation rows. */
  private continuation: RelayedProviderContinuation | null = null
  private readonly consumption = new RelayedProviderConsumption(() => {
    if (this.consumption.upTo(this.pushedSeq) > this.ackCursor.ackedSeq) {
      this.scheduleAck()
    }
  })
  /** The hook the stream's record reader calls (`claim`, then `taken` per record). */
  readonly recordTaking = this.consumption.taking
  private cancelAck: (() => void) | null = null
  private readonly acks = new RelayedProviderAckQueue((force) => this.ackNow(force))
  private stopped = false
  private releaseAborted = false
  private frozen = false

  constructor(private readonly options: RelayedProviderOutputOptions) {
    this.held = options.passWhileHeld
      ? new RelayedProviderHeldOutput(options.heldMaxChars, options.heldMaxEntries)
      : null
    options.ackFloor?.wake?.(() => this.scheduleAck())
  }

  /** Where the next attach starts: lines held but never handed on come again. */
  restartAt(fromSeq?: number): number {
    if (fromSeq !== undefined) {
      this.pushedSeq = fromSeq
      this.ackCursor.ackedSeq = fromSeq
      this.ackCursor.savedSeq = fromSeq
      this.ackCursor.keptFrom = null
      this.ackCursor.releasedThrough = fromSeq
      this.consumption.reset(fromSeq)
    }
    for (const seq of this.held?.reset() ?? []) {
      this.deliveredPending.delete(seq)
    }
    this.kept.lines.clear()
    this.deliveredSeq = this.pushedSeq
    return this.pushedSeq
  }

  line(event: RelayProtocol.ProviderRelayDataEvent['event'], seq: number, line: string): void {
    if (this.stopped) {
      return
    }
    if (event === 'relayInitialize') {
      this.initializeLine = line
      this.preambleArrived?.()
      return
    }
    // A fresh spawn's re-sent kept lines after a dropped stream are never read, so never held.
    if (event === 'relayKept') {
      return void (this.kept.take(this.held !== null, seq, line) && this.preambleArrived?.())
    }
    if (event === 'relayPending') {
      if (!this.deliveredPending.has(seq)) {
        this.deliveredPending.add(seq)
        void (this.held ? this.held.holdRequest(seq, line) : this.push(null, line))
      }
      this.preambleArrived?.()
      return
    }
    if (seq <= this.deliveredSeq) {
      return
    }
    this.deliver(seq, this.deliveredPending.has(seq) ? null : line)
  }

  /**
   * The attach reply comes on the control socket and its preamble (the initialize answer, held
   * requests and kept lines) on the stream socket, and nothing orders the two: resolves once the preamble the
   * reply names is here, or after `timeoutMs` (a stream that dropped reattaches anyway). `kept`:
   * the attach asked for kept lines, so it waits for those it names too.
   */
  awaitPreamble(attach: RelayProtocol.ProviderRelayAttachResult, timeoutMs: number, kept = false) {
    const { initializeResultSent: initialize, pending: pendingSeqs } = attach
    const keptSeqs = kept ? (attach.kept ?? []).map((line) => line.seq) : []
    const here = (): boolean =>
      (!initialize || this.initializeLine !== null) &&
      pendingSeqs.every((seq) => this.deliveredPending.has(seq)) &&
      keptSeqs.every((seq) => this.kept.lines.has(seq))
    return awaitRelayCondition(here, timeoutMs, (wake) => {
      this.preambleArrived = wake
    })
  }

  /** The replay may start inside an open item; preserves/merges any local held-cut continuation. */
  continueWith(continuation: RelayedProviderContinuation | null): void {
    if (!this.continuation) {
      this.continuation = continuation
      return
    }
    if (continuation) {
      this.continuation.mergeAttach(continuation)
    }
  }

  /** Extends an active continuation across another held-output cut, or starts one if none is active. */
  extendContinuation(
    create: () => RelayedProviderContinuation,
    through: number,
    dropped?: readonly string[]
  ): void {
    if (!this.continuation) {
      this.continuation = create()
      return
    }
    const retirements = this.continuation.extendCut(through, dropped)
    if (retirements.length > 0) {
      this.held?.holdRetirements(through, retirements)
    }
  }

  /** Active continuation mappings currently retained across cuts. */
  continuationMappings = (): number => this.continuation?.activeMovedCount ?? 0

  /** Active continuation collection sizes currently retained across cuts. */
  continuationCollectionSizes = () => this.continuation?.collectionSizes ?? EMPTY_CONTINUATION_SIZES

  /** Everything through `seq` (all handed on) was released, acked and given up by the daemon. */
  ackedThrough = (seq = this.pushedSeq): boolean =>
    !this.releaseAborted &&
    this.held === null &&
    this.ackCursor.keptFrom === null &&
    this.ackCursor.ackedSeq >= seq

  /** Output waits for the chat to be ready (`release()`). */
  get holding(): boolean {
    return this.held !== null
  }

  /** True when held replay ended early because output stopped or stdout closed. */
  get aborted(): boolean {
    return this.releaseAborted
  }

  /** Characters currently buffered in the held replay queue. */
  heldChars = (): number => this.held?.retainedChars ?? 0

  /** Entries currently buffered in the held replay queue. */
  heldEntries = (): number => this.held?.retainedEntries ?? 0

  /** Hands held output on in order, in slices; settles once nothing is held or stopped. */
  release(): Promise<void> {
    if (!this.held || this.stopped || this.frozen) {
      return Promise.resolve()
    }
    if (this.stdoutClosed()) {
      this.abortHeld()
      return Promise.resolve()
    }
    this.pump ??= startHeldReplayPump({
      stdout: this.options.stdout,
      held: () => this.held,
      stopped: () => this.stopped || this.frozen,
      push: (entry) => this.push(entry.seq, entry.line, entry.retirementSeq),
      onProgress: this.options.onReplayProgress,
      onStalled: this.options.onReplayStalled,
      onFinish: (complete) => {
        this.pump = null
        if (complete) {
          this.held = null
        } else if (!this.frozen) {
          this.abortHeld()
        }
      }
    })
    return this.pump?.done ?? Promise.resolve()
  }

  /** Permanently stops held replay pumping before a hand-off flush without aborting acks. */
  freezeRelease(): void {
    this.frozen = true
    this.pump?.stop()
  }

  /** Acks everything handed on now, after its durability barrier; `force` saves live text first. */
  settle(force = false, askedThrough = 0): Promise<void> {
    this.ackCursor.askedThrough = Math.max(this.ackCursor.askedThrough, force ? askedThrough : 0)
    this.clearAckTimer()
    return this.ack(force)
  }

  /** Before a hand-off: streamed text is saved first, so the last ack covers every line handed on
   *  (a cut item isn't kept whole, so a replay of a line the journal holds would show it twice). */
  async flush(waitMs = relayHandOffWaitMs()): Promise<void> {
    // A reader paused by its sink takes its buffered lines once that drains; they count too.
    await this.allTaken(waitMs)
    this.ackCursor.askedThrough = Math.max(this.ackCursor.askedThrough, this.deliveredSeq)
    this.clearAckTimer()
    await this.ack(false)
    // A release that ack learned of is recorded now (lines since are saved first): acks stop next.
    this.ackCursor.askedThrough = Math.max(this.ackCursor.askedThrough, this.deliveredSeq)
    return this.ackCursor.pendingCut ? this.ack(false) : undefined
  }

  /** Settles once the stream's reader took every line handed on, or after `waitMs` regardless. */
  allTaken = (waitMs: number): Promise<void> =>
    withTimeout(this.consumption.allTaken(), waitMs, undefined)

  /** No more acks or held replay pushes: the relay was handed off or closed. */
  stop(): void {
    this.stopped = true
    this.clearAckTimer()
    this.pump?.stop()
    this.abortHeld()
  }

  private stdoutClosed(): boolean {
    return this.options.stdout.destroyed || this.options.stdout.readableEnded
  }

  private abortHeld(): void {
    if (this.held !== null) {
      this.releaseAborted = true
      this.held.reset()
      this.held = null
    }
    this.stopped = true
    this.clearAckTimer()
    this.kept.lines.clear()
    this.continuation = null
  }

  /** `seq` null is a held request (not a spool position); `line` null only advances the cursor. */
  private deliver(seq: number | null, line: string | null): void {
    if (seq !== null) {
      this.deliveredSeq = Math.max(this.deliveredSeq, seq)
    }
    if (!this.held) {
      this.push(seq, line)
      return
    }
    if (line !== null && this.options.passWhileHeld?.(line)) {
      // Handed on now, but the cursor waits behind the held lines before it.
      this.push(null, line)
      this.held.hold(seq, '', false)
    } else {
      const cut = this.held.hold(seq, line ?? '', true)
      if (cut !== null) {
        this.options.onHeldCut?.(cut.through, cut.dropped)
      }
    }
  }

  private push(seq: number | null, given: string | null, retirementSeq?: number): boolean {
    if (this.stopped || this.stdoutClosed()) {
      return false
    }
    let line = given
    let ok = true
    // The floor reads each line as it is handed on: acks only ever cover what was.
    if (line && seq !== null) {
      const lines = this.continuation?.lines(seq, line, this.options.ackFloor) ?? [line]
      this.continuation = this.continuation?.done ? null : this.continuation
      // None: a line the journal saved already, so only the cursor moves.
      line = lines.pop() ?? null
      // Lines a continuation adds before this one go out ahead of it, under its seq.
      for (const added of lines) {
        if (this.stopped || this.stdoutClosed()) {
          return false
        }
        this.options.ackFloor?.observe(seq, added)
        // Counted before it is handed on: a flowing reader takes it inside push.
        this.consumption.pushed(true, this.pushedSeq)
        ok = this.options.stdout.push(`${added}\n`) && ok
        if (this.stopped || this.stdoutClosed()) {
          return false
        }
      }
      if (this.stopped || this.stdoutClosed()) {
        return false
      }
      if (line !== null) {
        this.options.ackFloor?.observe(seq, line)
      }
    } else if (line && retirementSeq !== undefined) {
      this.options.ackFloor?.observe(retirementSeq, line)
    }
    if (seq !== null && seq > this.pushedSeq) {
      this.pushedSeq = seq
      this.scheduleAck()
    }
    // The reader makes no record of a blank line, so it counts as the cursor alone.
    this.consumption.pushed(line !== null && /\S/.test(line), this.pushedSeq)
    if (line) {
      ok = this.options.stdout.push(`${line}\n`) && ok
    }
    return ok
  }

  private scheduleAck(): void {
    if (this.cancelAck || this.stopped) {
      return
    }
    const run = () => {
      this.cancelAck = null
      void this.ack()
    }
    this.cancelAck = this.options.scheduleAck?.(run) ?? ownAckTimer(run)
  }

  private clearAckTimer(): void {
    this.cancelAck?.()
    this.cancelAck = null
  }

  private ack = (force = false): Promise<void> => this.acks.ack(force)

  private ackNow(force: boolean): Promise<void> {
    return runRelayAck({
      force,
      options: this.options,
      cursor: this.ackCursor,
      heldFirstAfter: (released) => this.held?.firstAfter(released) ?? null,
      takenThrough: () => this.consumption.upTo(this.pushedSeq),
      deliveredSeq: this.deliveredSeq,
      stopped: () => this.stopped,
      scheduleAck: () => this.scheduleAck()
    })
  }
}
