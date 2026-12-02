import type { ProviderRelayOptions as RelayOptions } from './provider-relay-options'
import type {
  ProviderRelayAttachResult,
  ProviderRelayCreditResult,
  ProviderRelayDetachPolicy,
  ProviderRelayExit,
  ProviderRelayFailure,
  ProviderRelayInfo
} from '../protocol/daemon-provider-relay-protocol'
import { ProviderRelayPendingRequests } from './provider-relay-pending-requests'
import { ProviderRelayCut, type ProviderRelayAckOptions } from './provider-relay-cut'
import { providerRelayStopFlags, type ProviderRelayStop } from './provider-relay-detached-cap'
import { ProviderRelaySpool } from './provider-relay-spool'
import { ProviderRelayLineReader } from './provider-relay-line-reader'
import type { ProviderRelayAttachment, ProviderRelayStream } from './provider-relay-attachment'
import { ProviderRelayInput } from './provider-relay-input'
import { ProviderRelayIdleStop } from './provider-relay-idle-stop'
import type { RelayCreditGrant, RelayFlowAttachOptions } from './relay-delivery-window'
import { executeProviderRelayAttach } from './provider-relay-flow-pump'

/** One daemon-owned agent: its stdout spool, unanswered requests, and the one client attached. */
export class ProviderRelay {
  readonly relayId: string
  readonly chatKey: string
  readonly spawnedAtMs = Date.now()
  readonly pending = new ProviderRelayPendingRequests(() => this.spool.ackedSeq)
  private readonly spool: ProviderRelaySpool
  private attachment: ProviderRelayAttachment | null = null
  private readonly lines: ProviderRelayLineReader
  private readerBusy = false
  private exitStatus: ProviderRelayExit | null = null
  /** Set by the idle stop or the detached cap before it closes the agent; its exit says which. */
  stoppedBy: ProviderRelayStop = null
  /** The client's own acks that gave up an open kept span (the daemon's ask at its file cap). */
  private readonly cut = new ProviderRelayCut()
  private stdoutEnded = false
  private exitAnnounced = false
  private spoolPaused = false
  private readingPaused = false
  private failure: ProviderRelayFailure | null = null
  private readonly input: ProviderRelayInput
  /** The relay is kept until a client was actually sent its exit, so no outcome goes unseen. */
  private exitDelivered = false
  /** The attachment the exit last went to, so one client never gets it twice. */
  private exitSentTo: ProviderRelayAttachment | null = null
  private readonly idleStop: ProviderRelayIdleStop
  private readonly askedSeq = (): number | null =>
    this.attachment?.askedSeq(this.spool.ackedSeq, this.spool.streaming, this.spool.nextSeq) ?? null

  constructor(private readonly options: RelayOptions) {
    this.relayId = options.relayId
    this.chatKey = options.chatKey
    this.idleStop = ProviderRelayIdleStop.forRelay(this, options, () => this.spool.unacked())
    const stdout = options.managed.child.stdout
    this.input = new ProviderRelayInput(options.managed.child.stdin)
    this.pending.toAgent = (line) => this.attachment === null && this.input.writeLine(line)
    this.spool = new ProviderRelaySpool({
      path: options.spoolPath,
      deliver: (record) =>
        this.attachment?.sendLine('relayData', this.pending.answered.replayed(record)),
      onPressureChanged: (paused) => {
        this.spoolPaused = paused
        this.attachment?.whilePaused(paused, this.askedSeq)
        this.updateReading()
      },
      drained: () => this.attachment?.drained() ?? Promise.resolve(),
      onFileLost: () => this.fail('spool-unreadable'),
      onAckWanted: (seq) => this.attachment?.askForAckIfDue(seq, this.spool.ackedSeq),
      ackTargetSeq: () =>
        this.attachment?.flowControlled ? this.attachment.deliveredSeq : this.spool.nextSeq - 1,
      // Deferred, so the host's cleanup never runs inside a spool method.
      onDrained: () => queueMicrotask(() => options.onSettled())
    })
    this.lines = new ProviderRelayLineReader({
      spillPath: `${options.spoolPath}.line`,
      onLine: (line, bytes) => void (this.idleStop.quiet(line) || this.appendLine(line, bytes)),
      onBusy: (busy) => {
        this.readerBusy = busy
        this.updateReading()
      },
      ...(options.lineSpillBytes ? { spillBytes: options.lineSpillBytes } : {}),
      onLargeLine: (bytes) =>
        options.log?.('relay-large-line', { relayId: options.relayId, bytes }),
      onFailed: (reason) => this.fail(reason)
    })
    stdout.on('data', (chunk: Buffer) => this.lines.push(chunk))
    let ending = false
    const endStdout = (failed: boolean): void => {
      if (ending) {
        return
      }
      ending = true
      if (failed) {
        this.fail('line-unreadable')
      }
      void (failed ? this.lines.dispose() : this.lines.end()).then(this.onStdoutEnd)
    }
    stdout.once('end', () => endStdout(false))
    stdout.on('error', () => endStdout(true))
    options.managed.child.stdin.on('error', () => {})
    options.managed.onExit((exit) => {
      this.exitStatus = {
        code: exit.code,
        signal: exit.signal,
        ...(this.failure ? { error: this.failure } : {}),
        ...providerRelayStopFlags(this.stoppedBy)
      }
      this.pending.clear()
      this.idleStop.disarm()
      // Held requests no longer hold output back; the tail and stdout end must still drain.
      this.updateReading()
      // A processless or lost-outcome exit may never end stdout; it has nothing more to say.
      if (exit.processless) {
        this.stdoutEnded = true
      }
      this.announceExitIfDone()
      if (!this.attachment) {
        this.spool.closeHandle()
      }
      options.onSettled()
    })
  }

  get live(): boolean {
    return this.exitStatus === null
  }

  get attachedClientId(): string | null {
    return this.attachment?.clientId ?? null
  }

  /**
   * Ended, its exit sent to a client and fully acked: nothing left that a client could still need.
   * A client mid-attach hasn't had the exit yet, so a release during its replay can't remove it.
   */
  get finished(): boolean {
    return (
      this.exitDelivered &&
      this.stdoutEnded &&
      this.spool.drained &&
      (this.attachment === null || this.exitSentTo === this.attachment)
    )
  }

  get idleStopPolicy(): ProviderRelayIdleStop {
    return this.idleStop
  }

  attach(
    clientId: string,
    stream: ProviderRelayStream,
    fromSeq: number,
    flow?: RelayFlowAttachOptions
  ): Promise<ProviderRelayAttachResult> {
    return executeProviderRelayAttach(
      {
        relayId: this.relayId,
        spool: this.spool,
        pending: this.pending,
        idleStop: this.idleStop,
        cut: this.cut,
        options: this.options,
        getAttachment: () => this.attachment,
        setAttachment: (value) => void (this.attachment = value),
        state: () => ({
          exitStatus: this.exitStatus,
          exitAnnounced: this.exitAnnounced,
          spoolPaused: this.spoolPaused
        }),
        askedSeq: this.askedSeq,
        release: () => this.release(),
        detach: (id) => this.detach(id),
        sendExit: () => this.sendExit()
      },
      clientId,
      stream,
      fromSeq,
      flow
    )
  }

  detach(clientId?: string, policy?: ProviderRelayDetachPolicy | null): Promise<void> {
    if (clientId !== undefined && this.attachedClientId !== clientId) {
      return Promise.resolve()
    }
    this.release()
    // A dropped stream (app crash) arms the policy the app gave at spawn or attach.
    if (this.live) {
      this.idleStop.arm(policy ?? null)
    }
    const detached = this.spool.detach()
    if (!this.live) {
      this.spool.closeHandle()
    }
    this.options.onDetached()
    return detached
  }

  write(chunk: string): void {
    const data = this.input.take(chunk)
    const answered = this.pending.observeClientData(data)
    // A request stays owed until its answer has reached the agent; a failed write keeps it.
    this.input.write(data, (error) => {
      if (!error && answered.length > 0) {
        this.pending.releaseAnswered(answered)
        this.updateReading()
      }
    })
  }

  credit(clientId: string, grant: RelayCreditGrant): ProviderRelayCreditResult {
    const applied =
      this.attachment?.clientId === clientId
        ? this.attachment.grantCredit(grant.attachmentId, grant.grantId, grant.creditBytes)
        : null
    return applied ?? { applied: false, availableBytes: 0, lastGrantId: 0 }
  }

  ack(seq: number, keepFrom?: number, options: ProviderRelayAckOptions = {}) {
    if (this.attachment?.attachmentId !== options.attachmentId) {
      return { ackedThrough: this.spool.ackedSeq, truncatedThrough: this.spool.truncatedThrough }
    }
    if (this.attachment?.flowControlled && options.held) {
      throw new Error('Held relay ack is unsupported with flow control')
    }
    this.cut.record(seq, keepFrom, options)
    return {
      ackedThrough: this.spool.ack(seq, keepFrom, options.held === true),
      truncatedThrough: this.spool.truncatedThrough
    }
  }

  close(grace?: 'brief'): Promise<unknown> {
    if (this.attachment?.flowControlled) {
      this.release()
      void this.spool.detach()
    }
    this.input.flush()
    return this.options.managed.close(this.options.tree, grace === 'brief' ? { grace } : undefined)
  }

  info(): ProviderRelayInfo {
    return {
      relayId: this.relayId,
      chatKey: this.chatKey,
      agent: this.options.agent ?? null,
      pid: this.options.managed.child.pid ?? null,
      spawnedAtMs: this.spawnedAtMs,
      attached: this.attachment !== null,
      exit: this.exitStatus,
      nextSeq: this.spool.nextSeq,
      ackedSeq: this.spool.ackedSeq,
      pendingCount: this.pending.size
    }
  }

  async dispose(): Promise<void> {
    this.idleStop.disarm()
    this.release()
    if (this.live) {
      this.input.flush()
      void this.options.managed.close(this.options.tree).catch(() => {})
    }
    await Promise.all([this.spool.dispose(), this.lines.dispose()])
  }

  /** Output was lost, so the agent is ended with the reason rather than left to a chat that waits forever. */
  private fail(reason: ProviderRelayFailure): void {
    this.failure ??= reason
    if (this.exitStatus && !this.exitStatus.error) {
      this.exitStatus = { ...this.exitStatus, error: reason }
    }
    this.options.log?.('relay-output-lost', { relayId: this.relayId, reason })
    this.input.flush()
    void this.options.managed.close(this.options.tree).catch(() => {})
  }

  private readonly onStdoutEnd = (): void => {
    this.stdoutEnded = true
    this.announceExitIfDone()
    if (!this.live && !this.attachment) {
      this.spool.closeHandle()
    }
    this.options.onSettled()
  }

  private appendLine(line: string, bytes: number): void {
    // Observe before append so a reattaching client sees the request in the pending table.
    const seq = this.spool.nextSeq
    if (this.live) {
      this.pending.observeAgentLine({ seq, line })
      this.idleStop.observeAgentLine(line)
    }
    this.updateReading()
    this.spool.append(line, bytes)
  }

  /** Stdout pauses while the spool is at its cap or the agent is owed too many answers. */
  private updateReading(): void {
    // An exited agent answers nothing, so only the spool may still hold its output back.
    const paused = this.spoolPaused || this.readerBusy || (this.live && this.pending.full)
    if (paused !== this.readingPaused) {
      this.readingPaused = paused
      const { stdout } = this.options.managed.child
      void (paused ? stdout.pause() : stdout.resume())
    }
  }

  private release(): void {
    this.attachment?.release()
    this.attachment = null
    this.pending.answerHeld()
    // Answered held requests may free the table that paused stdout.
    this.updateReading()
  }

  private announceExitIfDone(): void {
    if (this.exitAnnounced || this.exitStatus === null || !this.stdoutEnded) {
      return
    }
    this.exitAnnounced = true
    if (this.attachment?.flowControlled) {
      this.spool.wakeDelivery()
    } else if (this.attachment && this.spool.streaming) {
      this.sendExit()
    }
  }

  private sendExit(): void {
    const a = this.attachment
    if (!a || this.exitSentTo === a || !this.exitStatus) {
      return
    }
    this.exitSentTo = a
    const sent = a.sendExit({ ...this.exitStatus, stderrTail: this.options.managed.stderrTail() })
    this.exitDelivered = this.exitDelivered || sent
  }
}
