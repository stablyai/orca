import { ProviderRelayCloseState } from './provider-relay-close-state'
import type { ProviderRelayOptions as RelayOptions } from './provider-relay-options'
import type {
  ProviderRelayAttachResult,
  ProviderRelayDetachPolicy,
  ProviderRelayExit,
  ProviderRelayFailure,
  ProviderRelayInfo,
  ProviderRelayRecord
} from '../protocol/daemon-provider-relay-protocol'
import { ProviderRelayPendingRequests } from './provider-relay-pending-requests'
import { ProviderRelayCut, type ProviderRelayAckOptions } from './provider-relay-cut'
import { providerRelayExit, type ProviderRelayStop } from './provider-relay-detached-cap'
import { ProviderRelaySpool } from './provider-relay-spool'
import { ProviderRelayAttachment, type ProviderRelayStream } from './provider-relay-attachment'
import { ProviderRelayInput } from './provider-relay-input'
import { ignoreProviderTransportError } from '../../provider-process/provider-child'
import {
  PROVIDER_GROUP_REAP_TIMEOUT_MS,
  PROVIDER_SUPERVISOR_REAP_NOW_SIGNAL
} from '../../provider-process/provider-process-supervisor'
import { waitAtMost } from './provider-relay-bounded-wait'
import { ProviderRelayIdleStop } from './provider-relay-idle-stop'
import { ProviderRelayStdoutPipe, RELAY_CLOSE_DRAIN_MAX_BYTES } from './provider-relay-stdout-pipe'

const RELAY_TAKEN_OVER = 'Relay attach superseded by a detach or another attach'
const SHUTDOWN_TERM_GRACE_MS = 1_000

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
  waitForLogin = true
  private stoppingClaude = false
  /** A client asked for a close, even one that found the agent already ended. */
  clientClosed = false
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
  readonly idleStopPolicy: ProviderRelayIdleStop
  /** What a paused relay asks its client to ack: only while streaming live, never mid-replay. */
  private readonly askedSeq = () => (this.spool.streaming ? this.spool.nextSeq - 1 : null)

  constructor(private readonly options: RelayOptions) {
    this.relayId = options.relayId
    this.chatKey = options.chatKey
    this.idleStopPolicy = ProviderRelayIdleStop.forRelay(this, options, () => this.spool.unacked())
    this.input = new ProviderRelayInput(options.managed.child.stdin)
    this.pending.toAgent = (line) =>
      !this.stoppingClaude && this.attachment === null && this.input.writeLine(line)
    this.spool = new ProviderRelaySpool({
      path: options.spoolPath,
      deliver: (record) => this.deliver(record),
      onPressureChanged: (paused) => {
        this.spoolPaused = paused
        this.attachment?.whilePaused(paused, this.askedSeq)
        this.stdoutPipe.setSpoolPaused(paused)
      },
      drained: () => this.attachment?.drained() ?? Promise.resolve(),
      onFileLost: () => this.fail('spool-unreadable'),
      onAckWanted: (seq) => this.attachment?.askForAck(seq),
      onPausedAckProgress: () => this.attachment?.rearmPausedAsks(this.askedSeq),
      // Deferred, so the host's cleanup never runs inside a spool method.
      onDrained: () => queueMicrotask(() => options.onSettled())
    })
    this.stdoutPipe = ProviderRelayStdoutPipe.forRelay(options, {
      isLive: () => this.live,
      isPendingFull: () => this.live && this.pending.full,
      isCloseDrainFull: () => this.spool.exceedsCapBy(RELAY_CLOSE_DRAIN_MAX_BYTES),
      onLine: (line, bytes) =>
        void (this.idleStopPolicy.quiet(line) || this.appendLine(line, bytes)),
      onFailed: (reason) => this.fail(reason),
      onEnded: () => this.stdoutDone(),
      onBusyChanged: () => this.stdoutPipe.syncReading()
    })
    options.managed.child.stdin.on('error', ignoreProviderTransportError)
    options.managed.onExit((exit) => {
      this.exitStatus = providerRelayExit(exit, this.failure, this.stoppedBy, this.closeRequested)
      this.pending.clear()
      this.idleStopPolicy.disarm()
      // A processless or lost-outcome exit may never end stdout; it has nothing more to say.
      if (exit.processless) {
        this.stdoutPipe.detach()
        this.stdoutEnded = true
      }
      // Held requests no longer hold output back; the tail and stdout end must still drain.
      this.stdoutPipe.syncReading()
      if (this.stdoutEnded) {
        this.options.managed.detachStderr?.()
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
      this.closeState.settled &&
      this.exitDelivered &&
      this.stdoutEnded &&
      this.spool.drained &&
      this.pending.size === 0 &&
      (this.attachment === null || this.exitSentTo === this.attachment)
    )
  }

  get reclaimable(): boolean {
    return (
      this.attachment === null && this.finished && this.spool.ackedSeq === this.spool.nextSeq - 1
    )
  }

  async attach(
    clientId: string,
    stream: ProviderRelayStream,
    fromSeq: number
  ): Promise<ProviderRelayAttachResult> {
    void (this.closeRequested && (await this.closeState.waitForClose()))
    if (stream.socket.destroyed || (this.stoppingClaude && this.live)) {
      throw new Error('Relay attach stream closed')
    }
    // Clamped before any wait: output arriving during the attach must stay above the cursor.
    const cursor = Math.min(fromSeq, this.spool.nextSeq - 1)
    this.idleStopPolicy.disarm()
    // Read before the replay: lines released later through this client's own acks reached it.
    const cut = this.cut.report(this.spool.truncatedThrough)
    this.options.log?.('relay-attached', { relayId: this.relayId, cursor, ...cut })
    this.release()
    // Live records wait for this attach's own replay, or they would reach the new client twice.
    this.spool.suspend()
    const gone = () => void this.detach(clientId)
    const attachment = new ProviderRelayAttachment(clientId, stream, this.relayId, gone)
    this.attachment = attachment
    const { initializeResult } = this.pending
    const { records: kept, lines: keptLines } = this.pending.kept.snapshot()
    const pending = this.pending.records()
    const sent = await attachment.sendPreamble(initializeResult, kept, pending)
    // A detach or takeover during the preamble owns the spool now; this attach must not touch it.
    if (!sent || this.attachment !== attachment) {
      throw new Error(RELAY_TAKEN_OVER)
    }
    let replayThroughSeq: number
    try {
      replayThroughSeq = await this.spool.attach(cursor)
    } catch (error) {
      if (this.attachment === attachment) {
        void this.detach(clientId)
      }
      throw error
    }
    // A superseded attach claims nothing: its client must not save a cursor past what it was sent.
    if (this.attachment !== attachment) {
      throw new Error(RELAY_TAKEN_OVER)
    }
    attachment.whilePaused(this.spoolPaused, this.askedSeq)
    if (this.exitAnnounced) {
      this.sendExit()
    }
    return {
      ...this.pending.kept.attachDetails(Math.max(cursor, this.spool.ackedSeq), keptLines),
      replayThroughSeq,
      pending: pending.map((record) => record.seq),
      maxClientRequestId: this.pending.maxClientRequestId,
      initializeResultSent: initializeResult !== null,
      stderrTail: this.options.managed.stderrTail(),
      exit: this.exitStatus,
      ...cut,
      ...this.idleStopPolicy.carriedWork()
    }
  }

  detach(clientId?: string, policy?: ProviderRelayDetachPolicy | null): Promise<void> {
    if (clientId !== undefined && this.attachedClientId !== clientId) {
      return Promise.resolve()
    }
    this.release()
    this.stdoutPipe.notifyState()
    // A dropped stream (app crash) arms the policy the app gave at spawn or attach.
    if (this.live) {
      this.idleStopPolicy.arm(policy ?? null)
    }
    const detached = this.spool.detach()
    if (!this.live) {
      this.spool.closeHandle()
    }
    this.options.onDetached()
    return detached
  }

  captureBeforeDelete(): Promise<void> | undefined {
    return this.options.tree?.capture()
  }

  write(chunk: string): void {
    if (this.stoppingClaude) {
      throw new Error('Claude is closing')
    }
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

  /** How far the spool released; past `keepFrom` once its file cap let a held replay go. */
  /** `truncatedThrough`: how far the spool let kept lines go on its own, at either cap. */
  ack(seq: number, keepFrom?: number, options: ProviderRelayAckOptions = {}) {
    this.cut.record(seq, keepFrom, options)
    const ackedThrough = this.spool.ack(seq, keepFrom, options.held === true)
    this.stdoutPipe.syncReading()
    return { ackedThrough, truncatedThrough: this.spool.truncatedThrough }
  }

  close(grace?: 'brief') {
    // A close of an agent that already exited (a chat reopened or deleted afterwards) stops nothing.
    this.closeRequested ||= this.live
    const child = this.options.managed.child
    if (this.live && this.waitForLogin && child.waitForClaudeRefresh && !this.stoppingClaude) {
      this.stoppingClaude = true
      void child.waitForClaudeRefresh(() => {
        this.input.writeLine(
          '{"type":"control_request","request_id":"orca-login-save","request":{"subtype":"interrupt"}}\n'
        )
      })
    }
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
    this.spool.beginCloseDrain()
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
      ...(this.stdoutEnded ? { outputEnded: true as const } : {}),
      ...(this.exitDelivered ? { exitDelivered: true as const } : {}),
      ...this.closeState.listed
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.idleStopPolicy.disarm()
    this.release()
    this.stdoutPipe.notifyState()
    // stdin end starts provider-exec's own close ladder; owner death would start the same one.
    void (this.live && this.close().catch(() => {}))
    this.options.managed.detachStderr?.()
    await Promise.all([this.spool.dispose(), this.stdoutPipe.dispose()])
  }

  /** Stops live POSIX supervised agents within shutdown budget; Windows/unsupervised use dispose(). */
  async disposeForShutdown(termGraceMs = SHUTDOWN_TERM_GRACE_MS): Promise<void> {
    if (!this.live || !this.options.managed.supervised) {
      return this.dispose()
    }
    this.disposed = true
    this.waitForLogin = false
    this.closeRequested = true
    this.idleStopPolicy.disarm()
    this.release()
    this.stdoutPipe.notifyState()
    this.options.managed.detachStderr?.()
    const stopLive = async (): Promise<void> => {
      const child = this.options.managed.child
      try {
        child.stdin.end()
      } catch {
        // A broken stdin pipe still requires process-group termination.
      }
      child.kill('SIGTERM')
      await waitAtMost(this.options.managed.exitPromise, termGraceMs)
      if (this.live) {
        child.kill(PROVIDER_SUPERVISOR_REAP_NOW_SIGNAL)
        await waitAtMost(this.options.managed.exitPromise, PROVIDER_GROUP_REAP_TIMEOUT_MS)
      }
    }
    await Promise.all([stopLive(), this.spool.dispose(), this.stdoutPipe.dispose()])
  }

  /** Output was lost, so the agent is ended with the reason rather than left to a chat that waits forever. */
  private fail(reason: ProviderRelayFailure): void {
    this.failure ??= reason
    // The agent may have exited already; its exit must still say why output stopped.
    if (this.exitStatus && !this.exitStatus.error) {
      this.exitStatus = { ...this.exitStatus, error: reason }
    }
    this.options.log?.('relay-output-lost', { relayId: this.relayId, reason })
    void this.close().catch(() => {})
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
      this.idleStopPolicy.observeAgentLine(line)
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

  private deliver(record: ProviderRelayRecord): void {
    this.attachment?.sendLine('relayData', this.pending.answered.replayed(record))
  }

  private announceExitIfDone(): void {
    if (this.exitAnnounced || this.exitStatus === null || !this.stdoutEnded) {
      return
    }
    this.exitAnnounced = true
    if (this.attachment && this.spool.streaming) {
      this.sendExit()
    }
  }

  private sendExit(): void {
    if (this.attachment === null || this.exitSentTo === this.attachment) {
      return
    }
    this.exitSentTo = this.attachment
    const sent = this.attachment.send({
      type: 'event',
      event: 'relayExit',
      sessionId: this.relayId,
      payload: { ...this.exitStatus, stderrTail: this.options.managed.stderrTail() }
    })
    this.exitDelivered ||= sent === true
    this.stdoutPipe.notifyState()
  }
}
