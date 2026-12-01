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
  failRelayedStart,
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
  readonly stdin: Writable = createRelayedStdin(
    (chunks, callback) => this.input(chunks, callback),
    () => this.close()
  )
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
  private pendingTailReattach = false
  private readonly lastTailReattachSeq: { value: number | null } = { value: null }
  private readonly exitDrainWaitMs: number
  private exitStatus: ProviderRelayExit | null = null
  private unbind: (() => void) | null = null
  private readonly output: RelayedProviderOutput
  /** Settles once a dropped stream is attached again (or given up), so input waits for it. */
  private reattached: Promise<void> = Promise.resolve()
  private writing: Promise<void> = Promise.resolve()
  private handingOff = false
  private readonly options: RelayedProviderChildOptions
  private readonly resolveReady: () => void
  private readonly rejectReady: (error: Error) => void

  constructor(options: RelayedProviderChildOptions) {
    super()
    this.options = options
    this.pid = options.pid
    this.exitDrainWaitMs = options.exitDrainWaitMs ?? EXIT_AFTER_OUTPUT_WAIT_MS
    this.parkedEndDeadline = new RelayedProviderExitDeadline(this.exitDrainWaitMs, () => {
      if (!this.handedOff && this.state !== 'exited' && this.parkedEnd) {
        const parked = this.parkedEnd
        this.parkedEnd = null
        this.output.abortStalledRelease()
        this.end(parked.exit, parked.lost)
      }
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
      onTailOverflow: () =>
        void (this.state === 'attaching' ? (this.pendingTailReattach = true) : this.reattach(true)),
      onHoldProgress: () => this.parkedEndDeadline.reset()
    })
    const { promise, resolve, reject } = Promise.withResolvers<void>()
    this.ready = promise
    this.resolveReady = resolve
    this.rejectReady = reject
    this.ready.catch(() => {})
  }

  get relayId(): string {
    return this.options.relayId
  }
  get exited(): ProviderRelayExit | null {
    return this.exitStatus
  }
  get initializeLine(): string | null {
    return this.output.initializeLine
  }
  get kept(): RelayedProviderOutput['kept'] {
    return this.output.kept
  }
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
        if (this.pendingTailReattach) {
          this.pendingTailReattach = false
          void this.reattach(true)
        }
      }
      this.resolveReady()
      return result
    } catch (error) {
      throw failRelayedStart(
        this.options,
        this.output,
        this.unbindRelay,
        this.rejectReady,
        this.end.bind(this),
        error
      )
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
    return this.options.channel.close(this.relayId, grace).then(
      () => {},
      () => {}
    )
  }

  /** Everything handed on is durable and acked, so a later attach replays nothing twice. */
  /** `waitMs`: a hand-off of this chat alone waits its own time for its reader, not quit's. */
  async settle(handingOff = false, waitMs?: number): Promise<void> {
    await this.writing
    await (handingOff ? this.output.flush(waitMs) : this.output.settle())
  }

  /** The attach's replay is in the journal and acked, so ending the agent loses none of it. */
  replayAcked = (): boolean =>
    this.output.ackedThrough(this.attachResult?.replayThroughSeq ?? Infinity)
  dropHeldOutput = (): void => void this.output.restartAt()
  private readonly unbindRelay = (): void => {
    this.unbind?.()
    this.unbind = null
  }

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
    this.unbindRelay()
    this.output.freeze()
    await this.settle(true, waitMs)
    this.state = 'detached'
    this.output.stop()
    this.emit(RELAYED_CHILD_HANDED_OFF)
    const p = typeof policy === 'function' ? policy() : policy
    await this.options.channel.detach(this.relayId, p)
  }

  private input(chunks: unknown[], callback: (error?: Error | null) => void): void {
    const sent = sendRelayedChunks(chunks, this.writing, (slice) =>
      sendRelayedInput(
        {
          state: () => this.state,
          ready: () => this.ready,
          reattached: () => this.reattached,
          write: (c) => this.options.channel.write(this.relayId, c)
        },
        slice
      )
    )
    this.writing = sent.catch(() => {})
    sent.then(
      () => callback(),
      (err: unknown) => callback(err instanceof Error ? err : new Error(String(err)))
    )
  }

  private reattach(fromTailOverflow = false): Promise<void> {
    return reattachRelayedChild(
      {
        options: this.options,
        output: this.output,
        preambleWaitMs: PREAMBLE_WAIT_MS,
        state: () => this.state,
        setState: (next) => void (this.state = next),
        handedOff: () => this.handedOff,
        releaseStarted: () => this.releaseStarted,
        setReattached: (promise) => void (this.reattached = promise),
        onQuitting: () => this.handOffOnQuit(),
        onReattached: () => this.releaseOutput(),
        onFailed: () => this.failReattach()
      },
      fromTailOverflow,
      this.lastTailReattachSeq
    )
  }

  private handOffOnQuit(): void {
    this.state = 'detached'
    this.parkedEndDeadline.clear()
    this.output.stop()
    this.unbindRelay()
    this.emit(RELAYED_CHILD_HANDED_OFF)
  }

  private failReattach(): void {
    this.parkedEndDeadline.clear()
    this.output.abortStalledRelease()
    const parked = this.parkedEnd
    this.parkedEnd = null
    this.end(parked?.exit ?? { code: null, signal: null }, true)
  }

  private onExit = (exit: ProviderRelayExit): void => this.end(exit, false)
  private end(exit: ProviderRelayExit, lost: boolean): void {
    if (this.state === 'exited' || this.state === 'detached') {
      return
    }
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
      this.output,
      this.unbindRelay,
      exit,
      this.signalCode,
      this.exitDrainWaitMs
    )
  }
}
