import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import type { ProviderChild } from '../provider-process/provider-child'
import { isProviderExitSignal, notifyProviderChild } from '../provider-process/provider-child'
import type {
  ProviderRelayAttachResult,
  ProviderRelayDetachPolicy,
  ProviderRelayExit
} from '../daemon/protocol/daemon-provider-relay-protocol'
import type { ProviderRelayChannel } from './provider-relay-channel'
import { sendRelayedProviderDetach, type RelayedDetachPolicy } from './relayed-provider-detach'
import { RelayedProviderAttachSnapshot } from './relayed-provider-attach-snapshot'
import {
  RelayedHandOffWrites,
  RelayedProviderInput,
  type RelayState
} from './relayed-provider-input'
import { RelayedProviderExitCleanup } from './relayed-provider-exit'
import type { RelayedProviderOutput, ProviderRelayAckFloor } from './relayed-provider-output'
import type { ProviderRelayRecordTaking } from './relayed-provider-consumption'
import {
  attachContinuation,
  RelayedProviderContinuation,
  type ProviderRelayItemContinuation
} from './relayed-provider-continuation'

/** How long an attach waits for its preamble's stream events after the reply. */
const PREAMBLE_WAIT_MS = 10_000

type RelayedProviderChildOptions = {
  channel: ProviderRelayChannel
  relayId: string
  pid: number
  /** Read at each attach and detach, so a settings change applies to the next one. */
  policy: () => ProviderRelayDetachPolicy
  /** During quit a dropped stream is the hand-off itself, not a fault to recover from. */
  quitting?: () => boolean
  /** Acks wait for it; false (streamed text not saved yet) skips the ack unless `force` saved it. */
  durable?: (force: boolean) => Promise<boolean>
  /** Holds output until `releaseOutput()`, except the lines this lets through (answers to new requests). */
  passWhileHeld?: (line: string) => boolean
  ackFloor?: ProviderRelayAckFloor
  /** Re-keys items a cap-cut replay starts inside, so they never overwrite their saved rows. */
  continuation?: ProviderRelayItemContinuation
}

/**
 * An agent the terminal daemon owns, seen through the relay as a child process: stdout is the
 * agent's lines in seq order (unanswered requests first), stdin goes out as `relayWrite`s.
 */
/** Emitted once the agent is the daemon's: this app no longer owns its process. */
export const RELAYED_CHILD_HANDED_OFF = 'handedOff'
/** Emitted once this child's detach hand-off finishes settling with the daemon (succeeded, failed, or stream closed). */
export const RELAYED_CHILD_DAEMON_DETACHED = 'daemonDetached'

export class RelayedProviderChild extends EventEmitter implements ProviderChild {
  readonly pid: number
  readonly relayId: string
  readonly stdout: Readable & { relayRecords: ProviderRelayRecordTaking } = Object.assign(
    new Readable({ read() {} }),
    {
      relayRecords: {
        claim: () => this.output.recordTaking.claim(),
        taken: () => this.output.recordTaking.taken(),
        uncounted: () => this.output.recordTaking.uncounted(),
        stopped: () => this.output.recordTaking.stopped?.(),
        seq: () => this.output.recordTaking.seq?.() ?? null
      }
    }
  )
  readonly stderr = new Readable({ read() {} })
  readonly stdin: RelayedProviderInput
  private readonly readiness = Promise.withResolvers<void>()
  readonly ready = this.readiness.promise
  connected = false
  killed = false
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  outcomeLost?: boolean
  /** What the first attach reported: request id floor, cached initialize answer, stderr, exit. */
  attachResult: ProviderRelayAttachResult | null = null
  /** The cursor this child last attached from. */
  attachedFrom = 0
  private state: RelayState = 'attaching'
  /** An end that came while output was held; it runs once the output is released. */
  private parkedEnd: { exit: ProviderRelayExit; lost: boolean } | null = null
  private exitStatus: ProviderRelayExit | null = null
  private unbind: (() => void) | null = null
  private replayEnded = false
  private replayWait?: PromiseWithResolvers<void>
  private readonly output: RelayedProviderOutput
  /** Settles once a dropped stream is attached again (or given up), so input waits for it. */
  private reattached: Promise<void> = Promise.resolve()
  private handingOff = false
  private readonly handOffWrites = new RelayedHandOffWrites()
  private readonly exitCleanup: RelayedProviderExitCleanup
  private transportEpoch = 0
  /** Whether the work its daemon tracked at the attach still holds (an unopened hand-back). */
  readonly attachSnapshot = new RelayedProviderAttachSnapshot()

  constructor(private readonly options: RelayedProviderChildOptions) {
    super()
    this.pid = options.pid
    this.relayId = options.relayId
    this.exitCleanup = new RelayedProviderExitCleanup(options.channel, options.relayId)
    this.output = this.attachSnapshot.output({
      stdout: this.stdout,
      replayPending: () => !!this.replayWait,
      onAck: () => this.checkReplay(),
      ack: (seq, keepFrom, flags, signal) =>
        this.exitCleanup.ack(options.channel.ack(options.relayId, seq, keepFrom, flags, signal)),
      scheduleAck: (run) => options.channel.scheduleAck(run),
      canScheduleAck: () => !this.handingOff,
      ...(options.durable ? { durable: options.durable } : {}),
      ...(options.passWhileHeld ? { passWhileHeld: options.passWhileHeld } : {}),
      ...(options.ackFloor ? { ackFloor: options.ackFloor } : {}),
      onHeldCut: (through) =>
        options.continuation &&
        this.output.continueWith(
          new RelayedProviderContinuation(options.continuation, options.relayId, through, through)
        )
    })
    // A failed attach is reported through `exit`; `ready` only says the launch settled.
    this.ready.catch(() => {})
    this.stdin = new RelayedProviderInput(
      {
        state: () => this.state,
        ready: () => this.ready,
        reattached: () => this.reattached,
        write: (data) => this.handOffWrites.send(() => options.channel.write(this.relayId, data))
      },
      () => this.close()
    )
  }

  get exited(): ProviderRelayExit | null {
    return this.exitStatus
  }

  /** The agent's answer to the first client's `initialize`, when this relay was reattached. */
  get initializeLine(): string | null {
    return this.output.initializeLine
  }

  /** Lines the daemon kept for this relay, by the seq they were spooled at; names are in `attachResult.kept`. */
  get kept(): RelayedProviderOutput['kept'] {
    return this.output.kept
  }

  /** Handed to the daemon, or being handed: a close meanwhile must not stop what quit keeps. */
  get handedOff(): boolean {
    return this.state === 'detached' || this.handingOff
  }
  readonly closeState = () => this.exitCleanup

  /** Attaches from `fromSeq`; the spool after it and unanswered requests then arrive as stdout. */
  async start(fromSeq: number): Promise<ProviderRelayAttachResult> {
    this.output.restartAt((this.attachedFrom = fromSeq))
    this.unbind = this.options.channel.bind(this.relayId, {
      paused: () => this.handingOff,
      line: (event, seq, line) => this.output.line(event, seq, line),
      ackWanted: (seq) => void this.output.settle(true, seq),
      exit: (exit) => this.end(exit, false),
      disconnected: (explicit) => {
        this.transportEpoch++
        this.attachSnapshot.spend()
        this.output.kept.cancelPreamble()
        this.output.pauseAcks()
        if (explicit) {
          this.endReplay()
        } else {
          void this.reattach()
        }
      },
      hostStopped: this.noteOwnerExited,
      unbound: () => {
        this.transportEpoch++
        this.endReplay()
        this.output.stop()
      }
    })
    const epoch = this.transportEpoch
    const assertValid = () => {
      const exited = this.state === 'exited' && !this.outcomeLost
      if (this.handedOff || (epoch !== this.transportEpoch && !exited)) {
        throw new Error('Relay attachment ended')
      }
    }
    try {
      const { channel, continuation } = this.options
      const kept = this.output.kept.wanted(this.output.holding)
      const result = await channel.attach(this.relayId, fromSeq, this.options.policy(), kept)
      assertValid()
      await this.output.awaitPreamble(result, PREAMBLE_WAIT_MS, kept)
      assertValid()
      this.output.deliveredPending.forgetSettled(fromSeq, result.pending)
      this.attachResult = result
      if (continuation) {
        this.output.continueWith(attachContinuation(continuation, this.relayId, fromSeq, result))
      }
      this.state = this.state === 'attaching' ? 'attached' : this.state
      this.readiness.resolve()
      return result
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error))
      this.readiness.reject(failure)
      if (this.output.holding && !this.handedOff) {
        // A reattach that never opened lets go of the relay: its output stays the daemon's, unacked.
        const current = epoch === this.transportEpoch
        this.unbindRelay()
        // One the daemon finished after this app gave up is handed back under its policy (sent
        // before any later attach on this connection, so it never detaches that one).
        if (current) {
          void this.options.channel.detach(this.relayId, this.options.policy()).catch(() => {})
        }
      }
      this.end({ code: null, signal: null }, true)
      throw failure
    }
  }

  /** A held replay isn't all handed on yet. */
  holdsOutput = (): boolean => this.output.holding
  /** Lets held output through, in order, once the consumer can route it; settles once all is. */
  releaseOutput = (): Promise<void> =>
    this.output.release().then(() => {
      this.checkReplay()
      const parked = this.parkedEnd
      this.parkedEnd = null
      void (parked && this.end(parked.exit, parked.lost))
    })

  kill(signal?: NodeJS.Signals | number): boolean {
    // A chat that gives up before it was ready still hears the agent's end, after its output.
    if (this.state === 'exited' || this.handedOff) {
      this.releaseOutput()
      return false
    }
    this.killed = true
    void this.close(signal === 'SIGKILL' ? 'brief' : undefined)
    return true
  }

  async captureBeforeDelete(): Promise<void> {
    await this.options.channel.captureBeforeDelete(this.relayId)
  }

  async close(grace?: 'brief'): Promise<void> {
    this.endReplay()
    this.releaseOutput()
    const shouldClose = this.state !== 'exited' || this.exitCleanup.isCloseUnproven
    if (!this.handedOff && !this.outcomeLost && shouldClose) {
      await this.exitCleanup.close(grace)
    }
  }

  noteOwnerExited = (): void => this.end({ code: null, signal: null }, true)
  /** The daemon confirmed the close, but its `relayExit` never came: the code and signal are unknown. */
  noteCloseConfirmed = (): void => this.end({ code: null, signal: null, closed: true }, false)

  /** Everything handed on is durable and acked, so a later attach replays nothing twice. */
  /** `waitMs`: a hand-off of this chat alone waits its own time for its reader, not quit's. */
  async settle(handingOff = false, waitMs?: number): Promise<void> {
    const epoch = this.transportEpoch
    await this.stdin.settled
    if (epoch === this.transportEpoch) {
      await (handingOff ? this.output.flush(waitMs) : this.output.settle())
    }
  }

  /** The attach's replay is in the journal and acked, so ending the agent loses none of it (false
   *  before any attach). */
  replayAcked = (): boolean =>
    this.output.ackedThrough(this.attachResult?.replayThroughSeq ?? Infinity)

  pendingReplay = (): Promise<void> | undefined => {
    if (this.replayEnded || this.replayAcked()) {
      return undefined
    }
    if (!this.replayWait) {
      this.replayWait = Promise.withResolvers<void>()
      // A quiet relay may still need its streamed text saved before it can ack.
      void this.settle(true).catch(() => this.scheduleReplayAck())
    }
    return this.replayWait.promise
  }

  private endReplay(): void {
    this.replayEnded = true
    this.output.cancelReplayRetry()
    this.checkReplay()
  }

  private checkReplay(): void {
    if (this.replayWait && (this.replayEnded || this.replayAcked())) {
      this.replayWait.resolve()
      this.replayWait = undefined
    }
  }

  scheduleReplayAck(): void {
    if (
      !this.replayEnded &&
      this.state === 'attached' &&
      this.stdin.writableLength === 0 &&
      !this.replayAcked()
    ) {
      this.output.scheduleAck()
    }
  }

  /** After a hand-back: output held for a chat that never opened goes (the daemon keeps it). */
  dropHeldOutput = (): void => void this.output.restartAt()

  /** The agent keeps running under the daemon; this app stops seeing it. A policy given as a
   *  function is read once nothing more is read, so its open work covers every line handled. */
  async detach(policy: RelayedDetachPolicy, waitMs?: number): Promise<void> {
    if (this.state === 'exited' || this.handedOff) {
      return
    }
    this.handingOff = true
    const epoch = this.transportEpoch
    // Nothing more is read first: a line read during the last ack would be saved but not acked.
    this.output.beginHandOff()
    this.handOffWrites.start()
    await this.settle(true, waitMs)
    await this.handOff(epoch === this.transportEpoch, policy)
  }

  private async handOff(current: boolean, policy: RelayedDetachPolicy): Promise<void> {
    this.markHandedOff()
    await sendRelayedProviderDetach(current, this.options, policy, () =>
      this.emit(RELAYED_CHILD_DAEMON_DETACHED)
    )
  }

  /** The daemon detached us when the stream dropped; the same daemon resumes from our cursor. */
  private async reattach(): Promise<void> {
    if (this.state === 'reattaching' && !this.handingOff) {
      return this.end({ code: null, signal: null }, true)
    }
    if (this.state !== 'attached' || this.handingOff) {
      return
    }
    const { policy, quitting } = this.options
    if (quitting?.()) {
      return this.markHandedOff(true)
    }
    this.state = 'reattaching'
    const epoch = this.transportEpoch
    const current = () =>
      this.transportEpoch === epoch && this.state === 'reattaching' && !this.handingOff
    const done = Promise.withResolvers<void>()
    this.reattached = done.promise
    try {
      // Each retry dispatch rechecks quit and hand-off too: a quit mid-retry hands the agent off,
      // but a removed relay's real exit still ends it (only a hand-off or newer transport loses it).
      const attached = await this.options.channel.reattach(
        this.relayId,
        () => this.output.restartAt(),
        policy,
        current,
        quitting
      )
      if (!attached || !current()) {
        // A quit mid-retry: a timed-out attempt may have installed an attach, so detach it first.
        return current() && quitting?.() ? await this.handOff(true, policy) : undefined
      }
      this.output.deliveredPending.forgetSettled(attached.fromSeq, attached.result.pending)
      this.output.scheduleAck()
      this.state = 'attached'
    } catch {
      // The host that owned the agent is gone, and the agent with it (its owner pipe closed).
      if (current()) {
        this.end({ code: null, signal: null }, true)
      }
    } finally {
      done.resolve()
    }
  }

  private markHandedOff(settled = false): void {
    this.state = 'detached'
    this.unbindRelay()
    this.emit(RELAYED_CHILD_HANDED_OFF)
    void (settled && this.emit(RELAYED_CHILD_DAEMON_DETACHED))
  }

  private readonly unbindRelay = (): void => {
    this.endReplay()
    this.output.stop()
    this.unbind?.()
    this.unbind = null
  }

  private end(exit: ProviderRelayExit, lost: boolean): void {
    if (this.state === 'exited' || this.state === 'detached') {
      return
    }
    // Output held for a reattach waits for its chat: the end comes after it, never before the chat exists.
    if (this.output.holding) {
      this.parkedEnd ??= { exit, lost }
      return
    }
    this.endReplay()
    this.state = 'exited'
    this.exitStatus = exit
    this.exitCode = exit.code
    this.signalCode = isProviderExitSignal(exit.signal) ? exit.signal : null
    this.outcomeLost ||= lost || undefined
    void (exit.stderrTail && this.stderr.push(exit.stderrTail))
    this.stderr.push(null)
    this.stdout.push(null)
    this.stdin.destroy()
    const onEvent = (event: 'exit' | 'close') =>
      notifyProviderChild(this, event, exit.code, this.signalCode)
    this.exitCleanup.finish(this.output, this.unbindRelay, onEvent, lost)
  }
}
