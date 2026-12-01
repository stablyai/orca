import { jsonProperty } from '../../shared/json-stream/json-value-property'
import type * as RelayProtocol from '../daemon/protocol/daemon-provider-relay-protocol'
import { RelayedProviderReplayPump } from './relayed-provider-replay-pump'
import { RelayedProviderConsumption } from './relayed-provider-consumption'
import { ownRelayAckTimer, RelayedProviderAckQueue } from './relayed-provider-ack-queue'
import { RelayedProviderDeliveredRequests } from './relayed-provider-delivered-requests'
import {
  relayAckFlags,
  type ProviderRelayAckFloor,
  type RelayedProviderOutputOptions
} from './relayed-provider-cut-keys'
import {
  awaitRelayPreamble,
  RelayedProviderKeptLines,
  relayHandOffWaitMs
} from './relayed-provider-kept-lines'
import type { RelayedProviderContinuation } from './relayed-provider-continuation'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'

export type { ProviderRelayAckFloor }

const seqOf = (value: unknown): number => (typeof value === 'number' ? value : 0)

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
  private ackedSeq = 0
  /** Every line through here was handed on and is in the journal (its barrier held). */
  private savedSeq = 0
  /** The floor the last ack kept from (the daemon keeps lines from it on for a later attach). */
  private keptFrom: number | null = null
  /** A forced ack released lines through here; a floor at or below it was already given up. */
  private releasedThrough = 0
  /**
   * The daemon's ask covers through here. A first answer can fall short (lines still on their way),
   * and the daemon won't ask again, so every ack until here saves what it must, as the first did.
   */
  private askedThrough = 0
  /** The floor gave up an open item; held until an ack carrying the cut succeeds. */
  private pendingCut = false
  /** Requests already handed on; an attach forgets those the daemon no longer holds. */
  readonly deliveredPending = new RelayedProviderDeliveredRequests()
  private preambleArrived: (() => void) | null = null
  private readonly pump: RelayedProviderReplayPump
  /** Permanent hand-off freeze: no more lines are accepted or released once `detach()` starts. */
  private freezing = false
  /** Set when a replay may start inside an open item: items cut by that move to continuation rows. */
  private continuation: RelayedProviderContinuation | null = null
  private readonly consumption = new RelayedProviderConsumption(() => {
    if (this.consumption.upTo(this.pushedSeq) > this.ackedSeq) {
      this.scheduleAck()
    }
  })
  /** The hook the stream's record reader calls (`claim`, then `taken` per record). */
  readonly recordTaking = this.consumption.taking
  private cancelAck: (() => void) | null = null
  private readonly acks = new RelayedProviderAckQueue((force) => this.ackNow(force))
  private stopped = false

  constructor(private readonly options: RelayedProviderOutputOptions) {
    this.pump = new RelayedProviderReplayPump({
      stdout: options.stdout,
      passWhileHeld: options.passWhileHeld,
      heldMaxChars: options.heldMaxChars,
      heldMaxEntries: options.heldMaxEntries,
      isStoppedOrFrozen: () => this.stopped || this.freezing,
      push: (seq, line) => this.push(seq, line),
      advanceDelivered: (seq) => {
        this.deliveredSeq = Math.max(this.deliveredSeq, seq)
      },
      onHeldCut: options.onHeldCut,
      onTailOverflow: options.onTailOverflow,
      onProgress: options.onHoldProgress
    })
    options.ackFloor?.wake?.(() => this.scheduleAck())
  }

  /** Where the next attach starts: lines held but never handed on come again. */
  restartAt(fromSeq?: number): number {
    if (fromSeq !== undefined) {
      this.pushedSeq = fromSeq
      this.ackedSeq = fromSeq
      this.savedSeq = fromSeq
      this.keptFrom = null
      this.releasedThrough = fromSeq
      this.consumption.reset(fromSeq)
    }
    for (const seq of this.pump.reset()) {
      this.deliveredPending.delete(seq)
    }
    this.kept.lines.clear()
    this.deliveredSeq = this.pushedSeq
    return this.pushedSeq
  }

  /** Prepares a fresh held buffer for a tail-overflow reattach from `pushedSeq`. */
  beginTailReattach(): number {
    this.pump.beginTailReattach(this.pushedSeq)
    this.deliveredSeq = this.pushedSeq
    return this.pushedSeq
  }

  line(event: RelayProtocol.ProviderRelayDataEvent['event'], seq: number, line: string): void {
    if (this.stopped || this.freezing) {
      return
    }
    if (event === 'relayInitialize') {
      this.initializeLine = line
      this.preambleArrived?.()
      return
    }
    // A fresh spawn's re-sent kept lines after a dropped stream are never read, so never held.
    if (event === 'relayKept') {
      return void (this.kept.take(this.pump.holding, seq, line) && this.preambleArrived?.())
    }
    if (event === 'relayPending') {
      if (this.pump.tailOverflow) {
        return
      }
      if (!this.deliveredPending.has(seq)) {
        this.deliveredPending.add(seq)
        if (this.pump.held) {
          this.pump.held.holdRequest(seq, line)
        } else {
          this.push(null, line)
        }
      }
      this.preambleArrived?.()
      return
    }
    if (
      this.pump.awaitingTailReattach &&
      seq > this.pump.tailReattachFromSeq &&
      seq <= this.deliveredSeq
    ) {
      // Stale pre-takeover frame arrived on the stream before the new attach's replay started.
      for (const pendingSeq of this.pump.held?.reset() ?? []) {
        this.deliveredPending.delete(pendingSeq)
      }
      this.pump.tailOverflow = false
      this.deliveredSeq = this.pump.tailReattachFromSeq
    }
    if (this.pump.tailOverflow) {
      return
    }
    if (seq <= this.deliveredSeq) {
      return
    }
    this.pump.deliver(seq, this.deliveredPending.has(seq) ? null : line)
  }

  /**
   * The attach reply comes on the control socket and its preamble (the initialize answer, held
   * requests and kept lines) on the stream socket, and nothing orders the two: resolves once the preamble the
   * reply names is here, or after `timeoutMs` (a stream that dropped reattaches anyway). `kept`:
   * the attach asked for kept lines, so it waits for those it names too.
   */
  awaitPreamble(attach: RelayProtocol.ProviderRelayAttachResult, timeoutMs: number, kept = false) {
    return awaitRelayPreamble(
      attach,
      timeoutMs,
      kept,
      () => this.initializeLine !== null,
      (seq) => this.deliveredPending.has(seq),
      (seq) => this.kept.lines.has(seq),
      (fn) => void (this.preambleArrived = fn)
    )
  }

  /** The replay may start inside an open item; set before release. */
  continueWith(continuation: RelayedProviderContinuation | null): void {
    this.continuation = continuation
  }

  /** Merges an attach-derived or pre-release local cut continuation without wiping an existing one. */
  mergeContinuation(continuation: RelayedProviderContinuation | null): void {
    if (!continuation) {
      return
    }
    if (this.continuation) {
      this.continuation.mergeAttach(continuation)
      return
    }
    this.continuation = continuation
  }

  /** Everything through `seq` (all handed on) was released, acked and given up by the daemon. */
  ackedThrough = (seq = this.pushedSeq): boolean =>
    !this.pump.holding && this.keptFrom === null && this.ackedSeq >= seq

  /** Output waits for the chat to be ready (`release()`). */
  get holding(): boolean {
    return this.pump.holding
  }

  /** Retained held-output stats for diagnostics and contract verification. */
  get heldStats(): { retainedChars: number; retainedEntries: number } | null {
    const held = this.pump.held
    return held && { retainedChars: held.retainedChars, retainedEntries: held.retainedEntries }
  }

  wakeRelease = (): void => this.pump.wake()
  release = (): Promise<void> => this.pump.release()
  abortStalledRelease = (): void => this.pump.abortStalled()
  finishTailReattach = (): void => this.pump.finishTailReattach()

  /** Acks everything handed on now, after its durability barrier; `force` saves live text first. */
  settle(force = false, askedThrough = 0): Promise<void> {
    this.askedThrough = Math.max(this.askedThrough, force ? askedThrough : 0)
    this.clearAckTimer()
    return this.ack(force)
  }

  /** Before a hand-off: streamed text is saved first, so the last ack covers every line handed on
   *  (a cut item isn't kept whole, so a replay of a line the journal holds would show it twice). */
  async flush(waitMs = relayHandOffWaitMs()): Promise<void> {
    // A reader paused by its sink takes its buffered lines once that drains; they count too.
    await this.allTaken(waitMs)
    this.askedThrough = Math.max(this.askedThrough, this.deliveredSeq)
    this.clearAckTimer()
    await this.ack(false)
    // A release that ack learned of is recorded now (lines since are saved first): acks stop next.
    this.askedThrough = Math.max(this.askedThrough, this.deliveredSeq)
    return this.pendingCut ? this.ack(false) : undefined
  }

  /** Settles once the stream's reader took every line handed on, or after `waitMs` regardless. */
  allTaken(waitMs: number): Promise<void> {
    return withTimeout(this.consumption.allTaken(), waitMs, undefined)
  }

  /** Permanently freezes output for hand-off while still allowing `flush()` to send the final ack. */
  freeze(): void {
    this.freezing = true
    this.pump.cancel()
  }

  /** No more acks: the relay was handed off. */
  stop(): void {
    this.stopped = true
    this.freezing = true
    this.pump.cancel()
    this.clearAckTimer()
  }

  private push(seq: number | null, given: string | null): boolean {
    let line = given
    let pushOk = true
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
        if (!this.pump.stdoutClosed()) {
          pushOk = this.options.stdout.push(`${added}\n`) && pushOk
        }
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
    if (line && !this.pump.stdoutClosed()) {
      pushOk = this.options.stdout.push(`${line}\n`) && pushOk
    }
    return pushOk
  }

  private scheduleAck(): void {
    if (this.cancelAck || this.stopped) {
      return
    }
    const run = () => {
      this.cancelAck = null
      void this.ack()
    }
    this.cancelAck = this.options.scheduleAck?.(run) ?? ownRelayAckTimer(run)
  }

  private clearAckTimer(): void {
    this.cancelAck?.()
    this.cancelAck = null
  }

  private ack(force = false): Promise<void> {
    return this.acks.ack(force)
  }

  private async ackNow(force: boolean): Promise<void> {
    // Only what the chat's reader took: a paused reader's lines are replayed after a crash.
    // Held for an opening chat, lines are received but not taken; the open waits on the agent,
    // which the daemon pauses at its cap until an ack, so its ask is answered by keeping them.
    const held = force && !this.options.ackFloor?.keepsHeldReplay
    const heldFrom = held ? (this.pump.held?.firstAfter(this.releasedThrough) ?? null) : null
    const target = Math.max(
      this.consumption.upTo(this.pushedSeq),
      heldFrom === null ? 0 : this.deliveredSeq
    )
    // Lines from the floor on (a streamed item still open) stay kept, so a reattach rewrites the
    // item whole. The daemon's ask while keeping (its file cap) releases them, and the forced
    // save keeps the text; an ask before any keep (its memory cap) starts keeping instead.
    const floor = this.options.ackFloor?.floor(target, this.releasedThrough) ?? null
    const usable = floor !== null && floor > this.releasedThrough && floor <= target
    const keepAt = usable ? Math.min(floor, heldFrom ?? floor) : heldFrom
    // Held lines the journal hasn't saved are never let go; the daemon spools them instead.
    const releasing = force && this.keptFrom !== null && heldFrom === null
    const keepFrom = keepAt !== null && !releasing ? keepAt : null
    // A hand-off owes the daemon the save point a named item's replay starts after.
    const names = this.options.ackFloor?.namesEveryAck === true
    const unsaved = names && this.savedSeq < Math.min(target, this.askedThrough)
    const idle = target <= this.ackedSeq && keepFrom === this.keptFrom && !this.pendingCut
    if ((idle && !unsaved) || this.stopped) {
      return
    }
    // Wait one turn so records just parsed reach the journal before its barrier is taken.
    await new Promise((resolve) => setImmediate(resolve))
    try {
      const owed = force || unsaved || this.ackedSeq < this.askedThrough
      // Only lines taken before the barrier: a release during it hands on lines it doesn't cover.
      const taken = this.consumption.upTo(this.pushedSeq)
      const durable = (await this.options.durable?.(owed)) !== false
      // Unsaved text is only in a kept item, a replay rewrites whole, unless the floor lets go of
      // open items (it names them): then only a held barrier lets the cursor move.
      if (!durable && (keepFrom === null || names)) {
        return
      }
      // Only a forced barrier saves deferrable streamed text too.
      this.savedSeq = Math.max(this.savedSeq, durable && owed ? Math.min(target, taken) : 0)
      // Giving up an open kept span: the next attach must know its replay starts inside an item.
      this.pendingCut ||= this.options.ackFloor?.tookCut?.() === true
      const cut = this.pendingCut || (force && keepFrom === null && this.keptFrom !== null)
      // Named on each try: a retry after a failed ack may carry a different cut.
      // Kept but not yet saved (held): the daemon spools it rather than let it go at its memory cap.
      const spooled = heldFrom !== null || !durable
      const { ackFloor } = this.options
      const flags = relayAckFlags(ackFloor, cut, spooled, keepFrom, target, this.savedSeq)
      const reply = await (keepFrom === null && Object.keys(flags).length === 0
        ? this.options.ack(target)
        : this.options.ack(target, keepFrom ?? undefined, flags))
      this.ackedSeq = Math.max(this.ackedSeq, target)
      this.pendingCut = false
      this.keptFrom = keepFrom
      if (force && keepFrom === null) {
        this.releasedThrough = Math.max(this.releasedThrough, target)
        this.options.ackFloor?.released?.(target)
      }
      // The daemon let kept lines go at a cap: they are given up, as a cut it records.
      const acked = seqOf(jsonProperty(reply, 'ackedThrough'))
      const truncated = seqOf(jsonProperty(reply, 'truncatedThrough'))
      const released = Math.max(keepFrom !== null && acked >= keepFrom ? acked : 0, truncated)
      if (released > this.releasedThrough) {
        // keptFrom stays: the daemon still keeps, so the next ack without a floor must reach it.
        this.releasedThrough = released
        this.options.ackFloor?.released?.(released)
        // The next ack records it as a cut naming exactly what it split, maybe nothing.
        this.pendingCut = true
        this.scheduleAck()
      }
    } catch {
      // Unacked output is replayed on the next attach; a later ack covers it.
    }
  }
}
