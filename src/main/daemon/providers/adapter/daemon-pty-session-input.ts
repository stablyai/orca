import type { InputAck, InputReply, NumberedInput } from '#shared/terminal/input/numbered-input'
import type { PtyCellSize } from '#shared/terminal/pty/pty-cell-size'
import type { DaemonPtyClosure } from './daemon-pty-closure'
import type { DaemonPtyDaemonRecovery } from './daemon-pty-daemon-recovery'
import type { DaemonPtyDaemonRespawn } from './daemon-pty-daemon-respawn'
import type { DaemonPtyEventSubscriptions } from './daemon-pty-event-subscriptions'
import type { DaemonPtyFocusTracker } from './daemon-pty-focus-tracker'
import type { DaemonPtySessions } from './daemon-pty-sessions'
import { isUnknownRequestTypeError } from '../../endpoint/identity/daemon-endpoint-errors'
import { DaemonRequestNotWrittenError, SessionInputClosedError } from '../../protocol/daemon-errors'
import { focusLossReportSupport } from '../../protocol/daemon-protocol-version'
import type { DaemonClient } from '../../transport/client/daemon-client'
import { PtyWriteUnavailableError } from '../../../providers/pty/write-unavailable-error'
import {
  writeRefused,
  type WriteSettlement
} from '#shared/terminal/pty/lifecycle/pty-write-settlement'

type SessionInputParts = {
  client: Pick<
    DaemonClient,
    | 'protocolVersion'
    | 'isConnected'
    | 'notify'
    | 'notifyWithSettlement'
    | 'request'
    | 'supportsNumberedInput'
    | 'supportsInputFocusClaim'
  >
  closure: Pick<DaemonPtyClosure, 'adoptionClosed'>
  respawn: Pick<DaemonPtyDaemonRespawn, 'canRespawn'>
  sessions: Pick<DaemonPtySessions, 'active' | 'inventory' | 'isInputClosed'>
  focusTracker: DaemonPtyFocusTracker
  recovery: Pick<DaemonPtyDaemonRecovery, 'armWriteRecovery' | 'isAwaitingRecovery'>
  events: Pick<DaemonPtyEventSubscriptions, 'emitWriteUnavailable'>
  markSessionDirty: (sessionId: string) => void
}

/** Everything Orca sends into a terminal, refused while its daemon cannot take it. */
export class DaemonPtySessionInput {
  private readonly pending = new Map<
    string,
    {
      id: string
      shell: string
      seq: number
      reply: InputReply
      resumed?: Map<number, InputReply>
      timer: NodeJS.Timeout
    }
  >()
  private focusLossReportRejected = false

  constructor(private readonly parts: SessionInputParts) {}

  /** A replacement daemon may support what the last one refused. */
  forgetRejections(): void {
    this.focusLossReportRejected = false
  }

  prepareInput(id: string): Promise<void> | undefined {
    if (this.parts.sessions.isInputClosed(id)) {
      throw new SessionInputClosedError(id)
    }
    this.prepareWrite(id)
    if (!this.parts.client.isConnected()) {
      throw new DaemonRequestNotWrittenError()
    }
    if (!this.parts.client.supportsInputFocusClaim() || this.parts.focusTracker.isClean(id)) {
      return undefined
    }
    return this.claimSessionFocus(id)
  }

  private async claimSessionFocus(id: string): Promise<void> {
    const token = this.parts.focusTracker.beginPreparation(id)
    let succeeded = false
    try {
      await this.parts.client.request('write', { sessionId: id, data: '', claimFocus: true })
      succeeded = this.parts.client.isConnected()
    } finally {
      this.parts.focusTracker.finishPreparation(id, token, succeeded)
    }
  }

  /** Tells the pane at the report and on each refused write, so one mounted later learns too. */
  reportClosedInput(id: string): boolean {
    const closed = this.parts.sessions.isInputClosed(id)
    if (closed) {
      this.parts.events.emitWriteUnavailable({ id, inputClosed: true })
    }
    return closed
  }

  getPtyAvailability(id: string): boolean | null {
    if (
      !this.parts.client.isConnected() ||
      this.parts.recovery.isAwaitingRecovery(id) ||
      this.parts.sessions.isInputClosed(id)
    ) {
      return false
    }
    // Inventory includes retained sessions this host has not attached yet.
    return this.parts.sessions.active.has(id) || this.parts.sessions.inventory.has(id)
  }

  write(id: string, data: string): boolean {
    // Remount recovery cannot reopen a live child's retired PTY master; refuse instead of dropping.
    if (this.reportClosedInput(id)) {
      return false
    }
    const recoverable = this.prepareWrite(id)
    const focusInToken = this.parts.focusTracker.observeWrite(id, data)
    let delivered = false
    try {
      delivered = this.finishWrite(
        id,
        this.parts.client.notify('write', { sessionId: id, data }),
        recoverable
      )
    } finally {
      if (focusInToken) {
        if (delivered && this.parts.client.isConnected()) {
          this.parts.focusTracker.markClean(id, focusInToken)
        } else {
          this.parts.focusTracker.releaseEpoch(id, focusInToken)
        }
      }
    }
    return delivered
  }

  writeNumbered(
    id: string,
    data: string,
    frame: NumberedInput,
    reply: InputReply
  ): InputAck['reason'] {
    const { client } = this.parts
    if (this.reportClosedInput(id)) {
      return 'closed'
    }
    const recoverable = this.prepareWrite(id)
    if (!client.isConnected()) {
      return 'not-ready'
    }
    if (!client.supportsNumberedInput()) {
      return 'unsupported'
    }
    const { stream, shell, seq, resumed } = frame
    let pending = this.pending.get(stream)
    if (pending && (pending.id !== id || pending.shell !== shell)) {
      return 'other-shell'
    }
    const delivered = client.notify('write', { sessionId: id, data, numbered: frame })
    if (!this.finishWrite(id, delivered, recoverable)) {
      return 'not-ready'
    }
    if (!pending) {
      const timer = setTimeout(() => {
        this.acknowledge(id, { stream, shell, applied: 0, reason: 'not-ready' })
      }, 5000)
      pending = { id, shell, seq, reply, timer }
      this.pending.set(stream, pending)
    }
    pending.reply = reply
    pending.seq = Math.max(seq, pending.seq)
    if (resumed) {
      pending.resumed ??= new Map()
      pending.resumed.set(seq, reply)
    }
    return undefined
  }

  acknowledge(id: string, ack: InputAck): void {
    const pending = this.pending.get(ack.stream)
    if (!pending || pending.id !== id || pending.shell !== ack.shell) {
      return
    }
    if ((ack.reason && ack.reason !== 'gap') || ack.applied >= pending.seq) {
      clearTimeout(pending.timer)
      this.pending.delete(ack.stream)
    } else {
      pending.timer.refresh()
    }
    const reply = pending.resumed?.get(ack.applied) ?? pending.reply
    pending.resumed?.delete(ack.applied)
    reply(ack)
  }

  /** Preserve ambiguous delivery as a settlement: throwing would look like proven refusal and permit replay. */
  async writeWithSettlement(id: string, data: string, policy?: 'typing'): Promise<WriteSettlement> {
    if (this.reportClosedInput(id)) {
      return writeRefused('provider_refused_write')
    }
    let recoverable: boolean
    try {
      recoverable = this.prepareWrite(id)
    } catch (error) {
      if (error instanceof PtyWriteUnavailableError) {
        // prepareWrite already armed recovery and wrote nothing, so this is proven refusal.
        return writeRefused('endpoint_awaiting_recovery')
      }
      throw error
    }
    const focusInToken = this.parts.focusTracker.observeWrite(id, data)
    let settlement: WriteSettlement | undefined
    try {
      // A slow reader must not let a keystroke disconnect every terminal sharing this socket.
      settlement = await this.parts.client.notifyWithSettlement(
        'write',
        { sessionId: id, data },
        policy === 'typing' ? Number.POSITIVE_INFINITY : undefined
      )
    } finally {
      if (focusInToken) {
        if (settlement?.outcome === 'accepted' && this.parts.client.isConnected()) {
          this.parts.focusTracker.markClean(id, focusInToken)
        } else {
          this.parts.focusTracker.releaseEpoch(id, focusInToken)
        }
      }
    }
    if (settlement.outcome !== 'accepted' && recoverable) {
      this.parts.recovery.armWriteRecovery(id)
    }
    return settlement
  }

  private prepareWrite(id: string): boolean {
    this.parts.markSessionDirty(id)
    // Remount recovery would erase legacy panes that cannot respawn; preserve their readable scrollback.
    const recoverable =
      this.parts.sessions.active.has(id) &&
      !this.parts.closure.adoptionClosed &&
      this.parts.respawn.canRespawn
    if (
      recoverable &&
      (this.parts.recovery.isAwaitingRecovery(id) || !this.parts.client.isConnected())
    ) {
      this.parts.recovery.armWriteRecovery(id)
      throw new PtyWriteUnavailableError(`Daemon PTY "${id}" is awaiting recovery`)
    }
    return recoverable
  }

  private finishWrite(id: string, delivered: boolean, recoverable: boolean): boolean {
    if (!delivered && recoverable) {
      this.parts.recovery.armWriteRecovery(id)
      throw new PtyWriteUnavailableError(`Daemon PTY "${id}" is awaiting recovery`)
    }
    return delivered
  }

  resize(id: string, cols: number, rows: number, cell?: PtyCellSize): void {
    this.parts.markSessionDirty(id)
    this.parts.client.notify('resize', { sessionId: id, cols, rows, cell })
  }

  async clearBuffer(id: string): Promise<void> {
    await this.parts.client.request('clearScrollback', { sessionId: id })
    this.parts.markSessionDirty(id)
  }

  async resetInputModes(id: string): Promise<void> {
    await this.parts.client.request('resetInputModes', { sessionId: id })
    this.parts.markSessionDirty(id)
  }

  async reportFocusLost(id: string): Promise<void> {
    const support = focusLossReportSupport(this.parts.client.protocolVersion)
    if (support === 'unsupported' || (support === 'ask' && this.focusLossReportRejected)) {
      return
    }
    this.parts.focusTracker.invalidate(id)
    try {
      await this.parts.client.request('reportFocusLost', { sessionId: id })
    } catch (error) {
      if (support !== 'ask' || !isUnknownRequestTypeError(error)) {
        throw error
      }
      // A v55 daemon from 1.4.251 predates the request; its replacement is asked again.
      this.focusLossReportRejected = true
    }
  }
}
