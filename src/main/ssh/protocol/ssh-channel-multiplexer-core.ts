import { FrameDecoder } from '../../../shared/remote-runtime/relay/relay-frame-decoder'
import type { DecodedFrame } from '../../../shared/remote-runtime/relay/relay-frame-decoder-contract'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  MessageType,
  encodeJsonRpcFrame,
  encodeKeepAliveFrame,
  parseJsonRpcMessage,
  KEEPALIVE_SEND_MS,
  TIMEOUT_MS,
  type JsonRpcMessage
} from './remote-frame-protocol'
import {
  SshMultiplexerTransportWriter,
  type MultiplexerTransport,
  type MultiplexerWriteSettlement,
  type MultiplexerWriterLane
} from './ssh-multiplexer-transport-writer'

type PendingRequest = {
  resolve: (result: unknown) => void
  reject: (error: Error) => void
  beforeResolve?: (result: unknown) => void
  timer: ReturnType<typeof setTimeout>
  cleanup: () => void
}

export type NotificationHandler = (method: string, params: Record<string, unknown>) => void
export type MethodNotificationHandler = (params: Record<string, unknown>) => void
export type RequestHandler = (params: Record<string, unknown>) => unknown

type MultiplexerDisposeReason = 'shutdown' | 'connection_lost'

// Centralize disposal errors so every producer preserves reconnect-overlay vs permanent-shutdown handling.
export function createSshDisposalError(reason: MultiplexerDisposeReason): Error & { code: string } {
  const lost = reason === 'connection_lost'
  const err = new Error(
    lost ? 'SSH connection lost, reconnecting...' : 'Multiplexer disposed'
  ) as Error & { code: string }
  err.code = lost ? 'CONNECTION_LOST' : 'DISPOSED'
  return err
}

const MAX_ORDINARY_UNACKED_TIMESTAMPS = 4095
const MAX_UNACKED_TIMESTAMPS = MAX_ORDINARY_UNACKED_TIMESTAMPS + 1
// Long tick gaps mean sleep/App Nap, not link death (#7773).
const WAKE_GAP_MS = KEEPALIVE_SEND_MS * 3

export abstract class SshChannelMultiplexerCore {
  private decoder: FrameDecoder
  private transport: MultiplexerTransport
  private writer: SshMultiplexerTransportWriter
  protected nextRequestId = 1
  private nextOutgoingSeq = 1
  private highestReceivedSeq = 0
  private highestAckedBySelf = 0
  private lastReceivedAt = Date.now()
  protected pendingRequests = new Map<number, PendingRequest>()
  protected notificationHandlers: NotificationHandler[] = []
  protected requestHandlers = new Map<string, RequestHandler>()
  // Dispatch streaming subscribers by method without adding branches to the generic fs.changed listener.
  protected methodNotificationHandlers = new Map<string, Set<MethodNotificationHandler>>()
  protected disposeHandlers: ((reason: 'shutdown' | 'connection_lost') => void)[] = []
  private connectionHealthTimer: ReturnType<typeof setInterval> | null = null
  protected disposed = false
  protected disposeReason: 'shutdown' | 'connection_lost' | null = null
  private decoderReadPaused = false

  private unackedTimestamps = new Map<number, number>()

  // Any inbound frame, including keepalive ACK, proves resume liveness without an RPC.
  protected livenessProbeWaiters: { succeed: () => void; fail: () => void }[] = []

  constructor(transport: MultiplexerTransport) {
    this.transport = transport
    this.writer = new SshMultiplexerTransportWriter(
      transport,
      (error) => this.handleProtocolError(error),
      (saturated) => this.handleWriterSaturationChange(saturated)
    )

    this.decoder = new FrameDecoder(
      (frame) => this.handleFrame(frame),
      (err) => this.handleProtocolError(err),
      {
        pause: () => this.pauseDecoderReads(),
        resume: () => this.resumeDecoderReads()
      }
    )

    transport.onData((data) => {
      if (this.disposed) {
        return
      }
      this.lastReceivedAt = Date.now()
      this.decoder.feed(data)
    })

    transport.onClose(() => {
      this.dispose('connection_lost')
    })

    if (this.disposed) {
      return
    }
    this.startConnectionHealthTimer()
  }

  dispose(reason: 'shutdown' | 'connection_lost' = 'shutdown'): void {
    if (this.disposed) {
      return
    }
    if (process.env.ORCA_SSH_MUX_DEBUG === '1') {
      console.warn(
        `[ssh-mux] Disposing multiplexer (reason: ${reason})`,
        new Error('dispose trace').stack
      )
    }
    this.disposed = true
    this.disposeReason = reason

    if (this.connectionHealthTimer) {
      clearInterval(this.connectionHealthTimer)
      this.connectionHealthTimer = null
    }

    for (const waiter of this.livenessProbeWaiters.splice(0)) {
      waiter.fail()
    }

    for (const [id, pending] of this.pendingRequests) {
      pending.cleanup()
      pending.reject(this.disposedError())
      this.pendingRequests.delete(id)
    }

    this.writer.dispose(this.disposedError())
    this.unackedTimestamps.clear()
    // Clear subscribers during teardown so late provider registration cannot leak session closures.
    this.notificationHandlers.length = 0
    this.methodNotificationHandlers.clear()
    this.decoder.reset()
    this.transport.close?.()

    for (const handler of this.disposeHandlers) {
      try {
        handler(reason)
      } catch {
        // Don't let a handler error prevent other handlers from running
      }
    }
    this.disposeHandlers.length = 0
  }

  isDisposed(): boolean {
    return this.disposed
  }

  protected disposedError(): Error & { code: string } {
    return createSshDisposalError(this.disposeReason ?? 'shutdown')
  }

  protected sendMessage(
    msg: JsonRpcMessage,
    onSettled?: (result: MultiplexerWriteSettlement) => void
  ): void {
    const seq = this.nextOutgoingSeq++
    const frame = encodeJsonRpcFrame(msg, seq, this.highestReceivedSeq)
    this.trackOutgoingTimestamp(seq, false)
    this.writer.enqueue(frame, messageLane(msg), onSettled)
  }

  protected sendKeepAlive(): void {
    if (this.disposed) {
      return
    }
    const seq = this.nextOutgoingSeq
    const frame = encodeKeepAliveFrame(seq, this.highestReceivedSeq)
    if (!this.writer.enqueue(frame, 'liveness')) {
      return
    }
    this.nextOutgoingSeq++
    this.trackOutgoingTimestamp(seq, true)
  }

  private handleFrame(frame: DecodedFrame): void {
    // Resolve resume probes on any decoded frame before ordinary dispatch (#7773).
    for (const waiter of this.livenessProbeWaiters.splice(0)) {
      waiter.succeed()
    }

    if (frame.id > this.highestReceivedSeq) {
      this.highestReceivedSeq = frame.id
    }

    // Header ACKs are untrusted uint32 values; work stays proportional to the
    // bounded set of sequence keys we actually retained.
    const acknowledgedSeq = Math.min(frame.ack, this.nextOutgoingSeq - 1)
    if (acknowledgedSeq > this.highestAckedBySelf) {
      for (const seq of this.unackedTimestamps.keys()) {
        if (seq <= acknowledgedSeq) {
          this.unackedTimestamps.delete(seq)
        }
      }
      this.highestAckedBySelf = acknowledgedSeq
    }

    if (frame.type === MessageType.KeepAlive) {
      return
    }

    if (frame.type === MessageType.Regular) {
      try {
        const msg = parseJsonRpcMessage(frame.payload)
        this.handleMessage(msg)
      } catch (err) {
        this.handleProtocolError(err)
      }
    }
  }

  // One timer preserves keepalive-send-before-health-check order while halving per-connection timers.
  private startConnectionHealthTimer(): void {
    let lastTickAt = Date.now()
    this.connectionHealthTimer = setInterval(() => {
      const now = Date.now()
      const sinceLastTick = now - lastTickAt
      lastTickAt = now
      // After sleep/App Nap reset old staleness before probing, then allow a full health window (#7773).
      const resumedAfterWake = sinceLastTick > WAKE_GAP_MS
      if (resumedAfterWake) {
        this.rebaseHealthClocks(now)
      }

      this.sendKeepAlive()

      // Never skip health checks for outbound saturation: inbound peer keepalives prove slow-but-live links; total inbound silence detects wedges.
      if (this.disposed || resumedAfterWake || this.decoderReadPaused) {
        return
      }

      const noDataReceived = now - this.lastReceivedAt > TIMEOUT_MS

      let oldestUnacked = Infinity
      for (const ts of this.unackedTimestamps.values()) {
        if (ts < oldestUnacked) {
          oldestUnacked = ts
        }
      }
      const oldestUnackedStale = oldestUnacked !== Infinity && now - oldestUnacked > TIMEOUT_MS

      if (noDataReceived && oldestUnackedStale) {
        this.handleProtocolError(new Error('Connection timed out (no ack received)'))
      }
    }, KEEPALIVE_SEND_MS)
  }

  private handleProtocolError(err: unknown): void {
    console.warn(`[ssh-mux] Protocol error: ${errorMessage(err)}`)
    this.dispose('connection_lost')
  }

  private trackOutgoingTimestamp(seq: number, liveness: boolean): void {
    const limit = liveness ? MAX_UNACKED_TIMESTAMPS : MAX_ORDINARY_UNACKED_TIMESTAMPS
    if (this.unackedTimestamps.size < limit) {
      this.unackedTimestamps.set(seq, Date.now())
    }
  }

  private pauseDecoderReads(): void {
    if (this.disposed || this.decoderReadPaused) {
      return
    }
    this.decoderReadPaused = true
    try {
      this.transport.pauseReads?.()
    } catch (error) {
      this.handleProtocolError(error)
    }
  }

  private resumeDecoderReads(): void {
    if (!this.decoderReadPaused) {
      return
    }
    this.decoderReadPaused = false
    if (this.disposed) {
      return
    }
    this.rebaseHealthClocks(Date.now())
    try {
      this.transport.resumeReads?.()
    } catch (error) {
      this.handleProtocolError(error)
    }
  }

  private handleWriterSaturationChange(saturated: boolean): void {
    if (!saturated && !this.disposed) {
      this.rebaseHealthClocks(Date.now())
    }
  }

  private rebaseHealthClocks(now: number): void {
    this.lastReceivedAt = now
    for (const seq of this.unackedTimestamps.keys()) {
      this.unackedTimestamps.set(seq, now)
    }
  }

  protected abstract handleMessage(msg: JsonRpcMessage): void
}

function messageLane(msg: JsonRpcMessage): MultiplexerWriterLane {
  return 'method' in msg && msg.method === 'pty.data' ? 'ordinary' : 'control'
}
