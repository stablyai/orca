import type {
  ProviderRelayCreditResult,
  ProviderRelayExit,
  ProviderRelayRecord
} from '../protocol/daemon-provider-relay-protocol'
import { streamFramesFor } from '../transport/framing/daemon-stream-data-split'
import {
  BINARY_STREAM_FRAMING,
  encodeBinaryRelayLineFrame,
  type DaemonStreamFraming
} from '../transport/framing/daemon-stream-binary-framing'
import { isHighSurrogate } from './provider-relay-input'
import type { RelayDeliveryWindow } from './relay-delivery-window'

/** Keeps each event frame well under the stream's line cap even after JSON escaping. */
const EVENT_PIECE_CHARS = 1024 * 1024
/** A paused relay asks its client again after this, backing off to the max until it resumes. */
export const RELAY_ACK_NUDGE_MS = 2_000
const RELAY_ACK_NUDGE_MAX_MS = 30_000
/** A client that leaves one seq unanswered this many times stops being asked until progress or resume. */
const RELAY_ACK_UNCHANGED_ASKS = 6

/** A piece never ends between the halves of a surrogate pair, so each piece encodes as UTF-8. */
function pieceEnd(line: string, offset: number): number {
  const end = Math.min(offset + EVENT_PIECE_CHARS, line.length)
  return end < line.length && isHighSurrogate(line.charCodeAt(end - 1)) ? end - 1 : end
}

/** The client's event stream; its close detaches the relay, as a closing stream detaches a PTY. */
export type ProviderRelayStream = {
  socket: {
    write(chunk: string | Uint8Array): unknown
    once(event: 'close' | 'drain', listener: () => void): unknown
    off(event: 'close' | 'drain', listener: () => void): unknown
    readonly destroyed: boolean
    readonly writableNeedDrain?: boolean
  }
  framing?: DaemonStreamFraming
}

export type ProviderRelayLineEvent = 'relayData' | 'relayPending' | 'relayInitialize' | 'relayKept'

/** One client's hold on a relay. Once released (detach or takeover) it sends nothing and waits on nothing. */
export class ProviderRelayAttachment {
  /** Drain waits in flight; release settles them so a client that stops reading holds nothing. */
  private readonly waits = new Set<() => void>()
  private released = false
  deliveredSeq = 0

  constructor(
    readonly clientId: string,
    private readonly stream: ProviderRelayStream,
    private readonly relayId: string,
    private readonly onClose: () => void,
    readonly window: RelayDeliveryWindow | null = null
  ) {
    stream.socket.once('close', onClose)
  }

  get active(): boolean {
    return !this.released
  }

  get attachmentId(): string | undefined {
    return this.window?.attachmentId
  }

  get flowControlled(): boolean {
    return this.window !== null
  }

  private nudge: ReturnType<typeof setTimeout> | null = null
  private paused = false
  /** The seq last asked while paused, and how many times in a row. */
  private asked: { seq: number; times: number } | null = null
  /** Set while a backed-up stream is awaited instead of a timer; asks again once it drains. */
  private onDrain: (() => void) | null = null
  /** Remembered while paused so flow-controlled delivery can arm nudging once a record lands. */
  private pausedAskedSeq: (() => number | null) | null = null

  recordDelivered(seq: number): void {
    if (seq > this.deliveredSeq) {
      this.deliveredSeq = seq
      if (this.pausedAskedSeq && !this.nudge && !this.onDrain && this.pausedAskedSeq() !== null) {
        this.whilePaused(true, this.pausedAskedSeq)
      }
    }
  }

  grantCredit(
    attachmentId: string,
    grantId: number,
    creditBytes: number
  ): ProviderRelayCreditResult | null {
    if (this.released || !this.window || this.window.attachmentId !== attachmentId) {
      return null
    }
    return this.window.grant(grantId, creditBytes)
  }

  release(): void {
    if (this.released) {
      return
    }
    this.released = true
    this.window?.invalidate()
    this.whilePaused(false, () => null)
    this.stream.socket.off('close', this.onClose)
    for (const settle of this.waits) {
      settle()
    }
  }

  /** True when the event was handed to the client's socket. */
  send(event: unknown): boolean {
    const { socket, framing } = this.stream
    if (this.released || socket.destroyed) {
      return false
    }
    try {
      socket.write(streamFramesFor(framing).control(event))
      return true
    } catch {
      this.onClose()
      return false
    }
  }

  sendLine(event: ProviderRelayLineEvent, { seq, line }: ProviderRelayRecord): void {
    let offset = 0
    do {
      const end = pieceEnd(line, offset)
      this.sendPiece(event, seq, line.slice(offset, end), end < line.length)
      offset = end
    } while (offset < line.length)
  }

  /** Sends a line in pieces, waiting for the socket after each; false once released or destroyed. */
  async sendPieces(event: ProviderRelayLineEvent, seq: number, line: string): Promise<boolean> {
    let offset = 0
    do {
      const end = pieceEnd(line, offset)
      if (!this.sendPiece(event, seq, line.slice(offset, end), end < line.length)) {
        return false
      }
      offset = end
      await this.drained()
      if (this.released || this.stream.socket.destroyed) {
        return false
      }
    } while (offset < line.length)
    return true
  }

  /** The initialize answer, kept lines and held requests, as events, so no reply line has to carry
   *  them; false once released. */
  async sendPreamble(
    initializeResult: string | null,
    kept: ProviderRelayRecord[],
    pending: ProviderRelayRecord[]
  ): Promise<boolean> {
    return (
      (initializeResult === null ||
        (await this.sendPieces('relayInitialize', 0, initializeResult))) &&
      (await this.sendRecords('relayKept', kept)) &&
      (await this.sendRecords('relayPending', pending))
    )
  }

  /** Kept lines or unanswered requests, in seq order; false once released. */
  async sendRecords(
    event: ProviderRelayLineEvent,
    records: ProviderRelayRecord[]
  ): Promise<boolean> {
    for (const { seq, line } of records) {
      if (!(await this.sendPieces(event, seq, line))) {
        return false
      }
    }
    return true
  }

  /**
   * While the relay is paused at its cap the ask goes again, backing off, so an answer that fell
   * short or went missing never stalls the agent. It stops once the relay resumes or detaches.
   * `askedSeq` is null when there is nothing to ask.
   */
  whilePaused(paused: boolean, askedSeq: () => number | null, delayMs = RELAY_ACK_NUDGE_MS): void {
    if (!paused || this.released) {
      this.pausedAskedSeq = null
      this.paused = false
      this.asked = null
      if (this.nudge) {
        clearTimeout(this.nudge)
        this.nudge = null
      }
      if (this.onDrain) {
        this.stream.socket.off('drain', this.onDrain)
        this.onDrain = null
      }
      return
    }
    this.pausedAskedSeq = this.flowControlled ? askedSeq : null
    // Nothing to ask (a replay still reading its spool; its end arms this again), or one seq asked
    // enough times: no timer runs until the relay resumes or has something new to ask.
    const pending = askedSeq()
    if (!this.paused) {
      this.paused = true
      if (this.asked?.seq !== pending) {
        this.asked = null
      }
    }
    if (this.nudge || this.onDrain || pending === null || this.askedOut(pending)) {
      return
    }
    this.nudge = setTimeout(() => {
      this.nudge = null
      const next = Math.min(delayMs * 2, RELAY_ACK_NUDGE_MAX_MS)
      // A client that isn't reading gets no asks and no polling: its stream's drain asks again.
      if (this.stream.socket.writableNeedDrain === true) {
        this.onDrain = () => {
          this.onDrain = null
          const seq = askedSeq()
          if (seq !== null) {
            this.askForAck(seq)
          }
          this.whilePaused(true, askedSeq, RELAY_ACK_NUDGE_MAX_MS)
        }
        this.stream.socket.once('drain', this.onDrain)
        return
      }
      const seq = askedSeq()
      if (seq !== null) {
        this.askForAck(seq)
      }
      this.whilePaused(true, askedSeq, next)
    }, delayMs)
    this.nudge.unref?.()
  }

  private askedOut(seq: number): boolean {
    return (
      this.asked !== null &&
      (this.paused || this.asked.seq === seq) &&
      this.asked.times >= RELAY_ACK_UNCHANGED_ASKS
    )
  }

  rearmPausedAsks(askedSeq: () => number | null): void {
    this.whilePaused(false, askedSeq)
    this.whilePaused(true, askedSeq)
  }

  askForAck(seq: number): void {
    if (this.askedOut(seq)) {
      return
    }
    const previous = this.asked
    const sameWindow = this.paused || previous?.seq === seq
    this.asked = { seq, times: (sameWindow ? (previous?.times ?? 0) : 0) + 1 }
    const payload = this.attachmentId ? { seq, attachmentId: this.attachmentId } : { seq }
    this.send({ type: 'event', event: 'relayAckWanted', sessionId: this.relayId, payload })
  }

  /** Clamps flow-controlled ack prompts to records actually delivered on this attachment. */
  askForAckIfDue(seq: number, ackedSeq: number): void {
    const target = this.flowControlled ? Math.min(seq, this.deliveredSeq) : seq
    if (!this.flowControlled || target > ackedSeq) {
      this.askForAck(target)
    }
  }

  askedSeq(ackedSeq: number, streaming: boolean, nextSeq: number): number | null {
    if (this.flowControlled) {
      return this.deliveredSeq > ackedSeq ? this.deliveredSeq : null
    }
    return streaming ? nextSeq - 1 : null
  }

  sendExit(exit: ProviderRelayExit): boolean {
    const payload = this.attachmentId ? { ...exit, attachmentId: this.attachmentId } : exit
    return this.send({ type: 'event', event: 'relayExit', sessionId: this.relayId, payload })
  }

  /** A binary stream carries the piece as raw bytes; an NDJSON one gets the JSON event. */
  private sendPiece(
    event: ProviderRelayLineEvent,
    seq: number,
    piece: string,
    more: boolean
  ): boolean {
    const { socket, framing } = this.stream
    if (this.released || socket.destroyed) {
      return false
    }
    const payload = {
      seq,
      ...(more ? { more: true as const } : {}),
      ...(this.attachmentId ? { attachmentId: this.attachmentId } : {})
    }
    const frame =
      framing === BINARY_STREAM_FRAMING
        ? encodeBinaryRelayLineFrame(this.relayId, event, payload, piece)
        : null
    try {
      socket.write(
        frame ??
          streamFramesFor(framing).control({
            type: 'event',
            event,
            sessionId: this.relayId,
            payload: { ...payload, line: piece }
          })
      )
      return true
    } catch {
      this.onClose()
      return false
    }
  }

  drained(): Promise<void> {
    const { socket } = this.stream
    if (this.released || !socket.writableNeedDrain || socket.destroyed) {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      const done = (): void => {
        socket.off('drain', done)
        socket.off('close', done)
        this.waits.delete(done)
        resolve()
      }
      this.waits.add(done)
      socket.once('drain', done)
      socket.once('close', done)
    })
  }
}
