import { ProviderRelayCloseState } from './provider-relay-close-state'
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
import type { ProviderRelayAttachment, ProviderRelayStream } from './provider-relay-attachment'
import { ProviderRelayInput } from './provider-relay-input'
import { ignoreProviderTransportError } from '../../provider-process/provider-child'
import { ProviderRelayIdleStop } from './provider-relay-idle-stop'
import type { RelayCreditGrant, RelayFlowAttachOptions } from './relay-delivery-window'
import { executeProviderRelayAttach } from './provider-relay-flow-pump'
import { ProviderRelayStdoutPipe, RELAY_CLOSE_DRAIN_MAX_BYTES } from './provider-relay-stdout-pipe'

/** One daemon-owned agent: its stdout spool, unanswered requests, and the one client attached. */
export class ProviderRelay {
  readonly relayId: string
  readonly chatKey: string
  readonly spawnedAtMs = Date.now()
  readonly pending = new ProviderRelayPendingRequests(() => this.spool.ackedSeq)
  private readonly spool: ProviderRelaySpool
  private attachment: ProviderRelayAttachment | null = null
  private exitStatus: ProviderRelayExit | null = null
  /** Set by the idle stop or the detached cap before it closes the agent; its exit says which. */
  stoppedBy: ProviderRelayStop = null
  /** The client's own acks that gave up an open kept span (the daemon's ask at its file cap). */
  private readonly cut = new ProviderRelayCut()
  /** The agent's stdout finished draining (EOF or post-exit flush settled). */
  stdoutEnded = false
  /** Orca stopped this agent (a chat's close, idle stop, lost output, shutdown), not its own exit. */
  closeRequested = false
  private disposed = false
  private readonly stdoutPipe: ProviderRelayStdoutPipe
  private exitAnnounced = false
  private spoolPaused = false
  private failure: ProviderRelayFailure | null = null
  private readonly input: ProviderRelayInput
  /** The relay is kept until a client was actually sent its exit, so no outcome goes unseen. */
  private exitDelivered = false
  /** The attachment the exit last went to, so one client never gets it twice. */
  private exitSentTo: ProviderRelayAttachment | null = null
  readonly closeState = new ProviderRelayCloseState()
  private readonly idleStop: ProviderRelayIdleStop
  private readonly askedSeq = (): number | null =>
    this.attachment?.askedSeq(this.spool.ackedSeq, this.spool.streaming, this.spool.nextSeq) ?? null

  constructor(private readonly options: RelayOptions) {
    this.relayId = options.relayId
    this.chatKey = options.chatKey
    this.idleStop = ProviderRelayIdleStop.forRelay(this, options, () => this.spool.unacked())
    this.input = new ProviderRelayInput(options.managed.child.stdin)
    this.pending.toAgent = (line) => this.attachment === null && this.input.writeLine(line)
    this.spool = new ProviderRelaySpool({
      path: options.spoolPath,
      deliver: (record) =>
        this.attachment?.sendLine('relayData', this.pending.answered.replayed(record)),
      onPressureChanged: (paused) => {
        this.spoolPaused = paused
        this.attachment?.whilePaused(paused, this.askedSeq)
        this.stdoutPipe.setSpoolPaused(paused)
      },
      drained: () => this.attachment?.drained() ?? Promise.resolve(),
      onFileLost: () => this.fail('spool-unreadable'),
      onAckWanted: (seq) => this.attachment?.askForAckIfDue(seq, this.spool.ackedSeq),
      ackTargetSeq: () =>
        this.attachment?.flowControlled ? this.attachment.deliveredSeq : this.spool.nextSeq - 1,
      onPausedAckProgress: () => this.attachment?.rearmPausedAsks(this.askedSeq),
      // Deferred, so the host's cleanup never runs inside a spool method.
      onDrained: () => queueMicrotask(() => options.onSettled())
    })
    this.stdoutPipe = ProviderRelayStdoutPipe.forRelay(options, {
      isLive: () => this.live,
      isPendingFull: () => this.live && this.pending.full,
      isCloseDrainFull: () => this.spool.exceedsCapBy(RELAY_CLOSE_DRAIN_MAX_BYTES),
      onLine: (line, bytes) => void (this.idleStop.quiet(line) || this.appendLine(line, bytes)),
      onFailed: (reason) => this.fail(reason),
      onEnded: () => this.stdoutDone(),
      onBusyChanged: () => this.stdoutPipe.syncReading()
    })
    options.managed.child.stdin.on('error', ignoreProviderTransportError)
    options.managed.onExit((exit) => {
      this.exitStatus = {
        code: exit.code,
        signal: exit.signal,
        ...(this.failure ? { error: this.failure } : {}),
        ...providerRelayStopFlags(this.stoppedBy)
      }
      this.pending.clear()
      this.idleStop.disarm()
      // A processless or lost-outcome exit may never end stdout; it has nothing more to say.
      if (exit.processless) {
        this.stdoutPipe.detach()
        this.stdoutEnded = true
      }
      // Held requests no longer hold output back; the tail and stdout end must still drain.
      this.stdoutPipe.syncReading()
      void (this.stdoutEnded && this.options.managed.detachStderr?.())
      this.announceExitIfDone()
      void (!this.attachment && this.spool.closeHandle())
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
      this.closeState.settled &&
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
    this.stdoutPipe.notifyState()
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
        this.stdoutPipe.syncReading()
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
    const ackedThrough = this.spool.ack(seq, keepFrom, options.held === true)
    this.stdoutPipe.syncReading()
    return { ackedThrough, truncatedThrough: this.spool.truncatedThrough }
  }

  close(grace?: 'brief') {
    if (this.attachment?.flowControlled) {
      this.release()
      this.stdoutPipe.notifyState()
      void this.spool.detach()
    }
    return this.closeManaged(grace)
  }

  private closeManaged(grace?: 'brief') {
    // A close of an agent that already exited (a chat reopened or deleted afterwards) stops nothing.
    this.closeRequested ||= this.live
    this.input.flush()
    return this.closeState.close(this.live, this.options.managed, this.options.tree, grace)
  }

  /**
   * After a close ends the agent, drains any paused unread stdout to the attached client and waits
   * for `relayExit` delivery. Returns false if delivery is still pending so the host keeps the relay.
   */
  async drainExitForClose(waitMs?: number): Promise<boolean> {
    const ready = (): boolean =>
      this.live ||
      this.disposed ||
      this.attachment === null ||
      (this.exitAnnounced && this.exitSentTo === this.attachment)
    return this.stdoutPipe.drainForClose(ready, waitMs)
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
      pendingCount: this.pending.size,
      ...(this.closeState.treeCloseUnproven ? { treeCloseUnproven: true as const } : {})
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.idleStop.disarm()
    this.release()
    this.stdoutPipe.notifyState()
    // stdin end starts provider-exec's own close ladder; owner death would start the same one.
    void (this.live && this.close().catch(() => {}))
    this.options.managed.detachStderr?.()
    await Promise.all([this.spool.dispose(), this.stdoutPipe.dispose()])
  }

  /** Output was lost, so the agent is ended with the reason rather than left to a chat that waits forever. */
  private fail(reason: ProviderRelayFailure): void {
    this.failure ??= reason
    if (this.exitStatus && !this.exitStatus.error) {
      this.exitStatus = { ...this.exitStatus, error: reason }
    }
    this.options.log?.('relay-output-lost', { relayId: this.relayId, reason })
    void this.closeManaged().catch(() => {})
  }

  private stdoutDone(): void {
    this.stdoutEnded = true
    if (!this.live) {
      this.options.managed.detachStderr?.()
    }
    if (!this.disposed) {
      this.announceExitIfDone()
      void (!this.live && !this.attachment && this.spool.closeHandle())
      this.options.onSettled()
    }
  }

  private appendLine(line: string, bytes: number): void {
    // Observe before append so a reattaching client sees the request in the pending table.
    const seq = this.spool.nextSeq
    if (this.live) {
      this.pending.observeAgentLine({ seq, line })
      this.idleStop.observeAgentLine(line)
    }
    this.spool.append(line, bytes)
    this.stdoutPipe.syncReading()
  }

  private release(): void {
    this.attachment?.release()
    this.attachment = null
    this.pending.answerHeld()
    // Answered held requests may free the table that paused stdout.
    this.stdoutPipe.syncReading()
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
    this.exitDelivered ||= sent === true
    this.stdoutPipe.notifyState()
  }
}
