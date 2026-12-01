import { EventEmitter } from 'node:events'
import { Readable, type Writable } from 'node:stream'
import type { ProviderChild } from '../provider-process/provider-child'
import { isProviderExitSignal } from '../provider-process/provider-child'
import type {
  ProviderRelayAttachResult,
  ProviderRelayDetachPolicy,
  ProviderRelayExit
} from '../daemon/protocol/daemon-provider-relay-protocol'
import { sendRelayedChunks, sendRelayedInput, type RelayState } from './relayed-provider-input'
import { RelayedProviderOutput } from './relayed-provider-output'
import { RelayedProviderExitDeadline } from './relayed-provider-exit-deadline'
import {
  createRelayedStdin,
  createRelayedStdout,
  finishRelayedChildStreams,
  reattachRelayedChild,
  type RelayedProviderChildOptions
} from './relayed-provider-reattach'
import type { ProviderRelayRecordTaking } from './relayed-provider-consumption'
import { attachContinuation, RelayedProviderContinuation } from './relayed-provider-continuation'

export type { RelayedProviderChildOptions }

/** How long an attach waits for its preamble's stream events after the reply. */
const PREAMBLE_WAIT_MS = 10_000
/** A reader paused this long past an exit (a stuck journal drain) no longer holds the exit back. */
const EXIT_AFTER_OUTPUT_WAIT_MS = 10_000

/**
 * An agent the terminal daemon owns, seen through the relay as a child process: stdout is the
 * agent's lines in seq order (unanswered requests first), stdin goes out as `relayWrite`s.
 */
/** Emitted once the agent is the daemon's: this app no longer owns its process. */
export const RELAYED_CHILD_HANDED_OFF = 'handedOff'

export class RelayedProviderChild extends EventEmitter implements ProviderChild {
  readonly pid: number
  readonly stdout: Readable & { relayRecords: ProviderRelayRecordTaking } = createRelayedStdout(
    () => this.output
  )
  readonly stderr = new Readable({ read() {} })
  readonly stdin: Writable
  readonly ready: Promise<void>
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
  /** Stall-only deadline for a parked exit once `releaseOutput()` has started. */
  private readonly parkedEndDeadline: RelayedProviderExitDeadline
  private releaseStarted = false
  private readonly exitDrainWaitMs: number
  private exitStatus: ProviderRelayExit | null = null
  private unbind: (() => void) | null = null
  private readonly output: RelayedProviderOutput
  /** Settles once a dropped stream is attached again (or given up), so input waits for it. */
  private reattached: Promise<void> = Promise.resolve()
  private writing: Promise<void> = Promise.resolve()
  private handingOff = false
  private readonly options: RelayedProviderChildOptions
  private resolveReady!: () => void
  private rejectReady!: (error: Error) => void

  constructor(options: RelayedProviderChildOptions) {
    super()
    this.options = options
    this.pid = options.pid
    this.exitDrainWaitMs = options.exitDrainWaitMs ?? EXIT_AFTER_OUTPUT_WAIT_MS
    this.parkedEndDeadline = new RelayedProviderExitDeadline(this.exitDrainWaitMs, () => {
      if (this.handedOff || this.state === 'exited') {
        return
      }
      const parked = this.parkedEnd
      this.parkedEnd = null
      if (!parked) {
        return
      }
      this.output.abortStalledRelease()
      this.end(parked.exit, parked.lost)
    })
    this.output = new RelayedProviderOutput({
      ...options,
      stdout: this.stdout,
      ack: (seq, keepFrom, flags) => options.channel.ack(options.relayId, seq, keepFrom, flags),
      scheduleAck: (run) => options.channel.scheduleAck(run),
      onHeldCut: (through) =>
        options.continuation &&
        this.output.mergeContinuation(
          new RelayedProviderContinuation(options.continuation, options.relayId, through, through)
        ),
      onTailOverflow: () => void this.reattach(true),
      onHoldProgress: () => this.parkedEndDeadline.reset()
    })
    const ready = Promise.withResolvers<void>()
    ;({ promise: this.ready, resolve: this.resolveReady, reject: this.rejectReady } = ready)
    // A failed attach is reported through `exit`; `ready` only says the launch settled.
    this.ready.catch(() => {})
    this.stdin = createRelayedStdin(
      (chunks, callback) => this.input(chunks, callback),
      () => this.close()
    )
  }

  get relayId(): string {
    return this.options.relayId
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

  /** Attaches from `fromSeq`; the spool after it and unanswered requests then arrive as stdout. */
  async start(fromSeq: number): Promise<ProviderRelayAttachResult> {
    this.output.restartAt((this.attachedFrom = fromSeq))
    this.unbind = this.options.channel.bind(this.relayId, {
      line: (event, seq, line) => this.output.line(event, seq, line),
      ackWanted: (seq) => void this.output.settle(true, seq),
      exit: (exit) => this.onExit(exit),
      disconnected: () => void this.reattach()
    })
    try {
      const { channel } = this.options
      const kept = this.output.kept.wanted(this.output.holding)
      const result = await channel.attach(this.relayId, fromSeq, this.options.policy(), kept)
      await this.output.awaitPreamble(result, PREAMBLE_WAIT_MS, kept)
      this.output.deliveredPending.forgetSettled(fromSeq, result.pending)
      this.attachResult = result
      const { continuation } = this.options
      if (continuation) {
        this.output.mergeContinuation(
          attachContinuation(continuation, this.relayId, fromSeq, result)
        )
      }
      if (this.state === 'attaching') {
        this.state = 'attached'
      }
      this.resolveReady()
      return result
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error))
      this.rejectReady(failure)
      if (this.output.holding) {
        // A reattach that never opened lets go of the relay: its output stays the daemon's, unacked.
        this.output.stop()
        this.unbindRelay()
        // One the daemon finished after this app gave up is handed back under its policy (sent
        // before any later attach on this connection, so it never detaches that one).
        void this.options.channel.detach(this.relayId, this.options.policy()).catch(() => {})
      }
      this.end({ code: null, signal: null }, true)
      throw failure
    }
  }

  /** Lets held output through, in order, once the consumer can route it. */
  releaseOutput(): void {
    if (this.handedOff || this.state === 'exited') {
      return
    }
    this.releaseStarted = true
    if (this.parkedEnd) {
      this.parkedEndDeadline.arm()
    }
    void this.output.release().then(() => {
      if (this.handedOff || this.state === 'exited' || this.output.holding) {
        return
      }
      this.parkedEndDeadline.clear()
      const parked = this.parkedEnd
      this.parkedEnd = null
      if (parked) {
        this.end(parked.exit, parked.lost)
      }
    })
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    if (this.state === 'exited' || this.handedOff) {
      return false
    }
    // A chat that gives up before it was ready still hears the agent's end, after its output.
    this.releaseOutput()
    this.killed = true
    void this.options.channel
      .close(this.relayId, signal === 'SIGKILL' ? 'brief' : undefined)
      .catch(() => {})
    return true
  }

  close(grace?: 'brief'): Promise<void> {
    if (this.state === 'exited' || this.handedOff) {
      return Promise.resolve()
    }
    this.releaseOutput()
    const done = (): void => {}
    return this.options.channel.close(this.relayId, grace).then(done, done)
  }

  /** Everything handed on is durable and acked, so a later attach replays nothing twice. */
  /** `waitMs`: a hand-off of this chat alone waits its own time for its reader, not quit's. */
  async settle(handingOff = false, waitMs?: number): Promise<void> {
    await this.writing
    await (handingOff ? this.output.flush(waitMs) : this.output.settle())
  }

  /** The attach's replay is in the journal and acked, so ending the agent loses none of it (false
   *  before any attach). */
  replayAcked = (): boolean =>
    this.output.ackedThrough(this.attachResult?.replayThroughSeq ?? Infinity)

  /** After a hand-back: output held for a chat that never opened goes (the daemon keeps it). */
  dropHeldOutput = (): void => void this.output.restartAt()

  /** The agent keeps running under the daemon; this app stops seeing it. A policy given as a
   *  function is read once nothing more is read, so its open work covers every line handled. */
  async detach(
    policy: ProviderRelayDetachPolicy | (() => ProviderRelayDetachPolicy),
    waitMs?: number
  ): Promise<void> {
    if (this.state === 'exited' || this.handedOff) {
      return
    }
    this.handingOff = true
    this.parkedEndDeadline.clear()
    // Nothing more is read or released first: a line read during the last ack would be saved but not acked.
    this.unbindRelay()
    this.output.freeze()
    await this.settle(true, waitMs)
    this.state = 'detached'
    this.output.stop()
    this.emit(RELAYED_CHILD_HANDED_OFF)
    await this.options.channel.detach(
      this.relayId,
      typeof policy === 'function' ? policy() : policy
    )
  }

  private input(chunks: unknown[], callback: (error?: Error | null) => void): void {
    const sent = sendRelayedChunks(chunks, this.writing, (slice) => this.send(slice))
    this.writing = sent.catch(() => {})
    sent.then(
      () => callback(),
      (error: unknown) => callback(error instanceof Error ? error : new Error(String(error)))
    )
  }

  private send(data: string): Promise<void> {
    return sendRelayedInput(
      {
        state: () => this.state,
        ready: () => this.ready,
        reattached: () => this.reattached,
        write: (chunk) => this.options.channel.write(this.relayId, chunk)
      },
      data
    )
  }

  /** The daemon detached us (or tail-overflow shed lines under backpressure); resume from our cursor. */
  private reattach(fromTailOverflow = false): Promise<void> {
    return reattachRelayedChild(
      {
        options: this.options,
        output: this.output,
        state: () => this.state,
        setState: (next) => {
          this.state = next
        },
        handedOff: () => this.handedOff,
        releaseStarted: () => this.releaseStarted,
        setReattached: (promise) => {
          this.reattached = promise
        },
        onQuitting: () => {
          this.state = 'detached'
          this.parkedEndDeadline.clear()
          this.output.stop()
          this.unbindRelay()
          this.emit(RELAYED_CHILD_HANDED_OFF)
        },
        onReattached: () => this.releaseOutput(),
        onFailed: () => {
          this.parkedEndDeadline.clear()
          this.output.abortStalledRelease()
          const parked = this.parkedEnd
          this.parkedEnd = null
          this.end(parked?.exit ?? { code: null, signal: null }, true)
        }
      },
      fromTailOverflow
    )
  }

  private readonly unbindRelay = (): void => {
    this.unbind?.()
    this.unbind = null
  }

  private onExit = (exit: ProviderRelayExit): void => this.end(exit, false)

  private end(exit: ProviderRelayExit, lost: boolean): void {
    if (this.state === 'exited' || this.state === 'detached') {
      return
    }
    // Output held for a reattach waits for its chat: the end comes after it, never before the chat exists.
    if (this.output.holding) {
      this.parkedEnd ??= { exit, lost }
      if (this.releaseStarted) {
        this.parkedEndDeadline.arm()
      }
      return
    }
    this.parkedEndDeadline.clear()
    this.state = 'exited'
    this.exitStatus = exit
    this.exitCode = exit.code
    this.signalCode = isProviderExitSignal(exit.signal) ? exit.signal : null
    if (lost) {
      this.outcomeLost = true
    }
    finishRelayedChildStreams(
      this,
      { stdout: this.stdout, stderr: this.stderr, stdin: this.stdin },
      this.output,
      this.unbindRelay,
      exit,
      this.signalCode,
      this.exitDrainWaitMs
    )
  }
}
