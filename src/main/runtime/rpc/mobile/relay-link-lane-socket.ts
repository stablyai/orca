import { EventEmitter } from 'node:events'
import type { WebSocket } from 'ws'
import type {
  WsOutboundEnqueueOptions,
  WsOutboundEnqueueResult,
  WsOutboundQueuePriority
} from '../../../../shared/network/websocket/ws-outbound-backpressure-queue'
import {
  encodeLaneClose,
  encodeLaneMessage,
  LaneMessageAssembler,
  type LaneFrame
} from '../../../../shared/remote-runtime/protocol/relay-link-lanes'
import { REMOTE_RUNTIME_MAX_INBOUND_FRAME_BYTES } from '../../../../shared/remote-runtime/remote-runtime-memory-limits'

/** The carrying link's sealed channel. A send is null once that link can't take one. */
export type LaneLink = {
  enqueueLaneFrame: (
    frame: Uint8Array,
    options: WsOutboundEnqueueOptions
  ) => WsOutboundEnqueueResult | null
}

// A lane with this much waiting in its link's queue adds no more, so other lanes get their turn and
// its own urgent frames, which can't pass what it already sealed, wait for little.
const MAX_WAITING_BYTES = 64 * 1024
// All lanes of a link together: far below what makes its queue overflow, which would end them all.
const MAX_LINK_WAITING_BYTES = 8 * 1024 * 1024
// Small frames count for more than they carry: the link's queue is bounded by frames too.
const MIN_COUNTED_FRAME_BYTES = 4 * 1024
// Larger than any soft cap: the lane's own queue holds its frames until this lifts.
const HELD = Number.MAX_SAFE_INTEGER
// A hello or a sign-in is a few KB; until one succeeds, a lane may hold no more.
const MAX_SIGN_IN_MESSAGE_BYTES = 32 * 1024

/** One lane as its channel sees it: what that channel uses of a `ws` socket. */
export class LaneSocket extends EventEmitter {
  readonly OPEN = 1
  readonly CLOSED = 3
  readyState = 1
  /** The share device signed in on it. */
  deviceId: string | null = null
  private readonly assembler = new LaneMessageAssembler()
  // In the link's queue; the ordinary ones, or all.
  private waitingOrdinary = 0
  private waiting = 0
  private nextPriority: WsOutboundQueuePriority | null = null

  constructor(
    private readonly lane: number,
    private readonly link: LaneLink,
    /** What all lanes of the link have waiting. */
    private readonly linkWaiting: { bytes: number },
    private readonly onEnd: () => void
  ) {
    super()
  }

  get bufferedAmount(): number {
    return this.bufferedAmountFor('normal')
  }

  /**
   * Whether the lane's own queue keeps a frame of this priority back. Not for the link's backlog, where
   * each lane gets its turn: lanes polling for room instead would leave it to the quickest.
   * An urgent frame passes other lanes' but never this lane's own, which are sealed in order.
   */
  bufferedAmountFor(priority: WsOutboundQueuePriority): number {
    return this.waiting >= MAX_WAITING_BYTES ||
      this.linkWaiting.bytes >= MAX_LINK_WAITING_BYTES ||
      (priority === 'high' && this.waitingOrdinary > 0)
      ? HELD
      : 0
  }

  /** The priority of the next send. Without one it is the handshake's, which nothing should delay. */
  sendNextAs(priority: WsOutboundQueuePriority): void {
    this.nextPriority = priority
  }

  send(message: string | Uint8Array): void {
    const urgent = (this.nextPriority ?? 'high') === 'high'
    this.nextPriority = null
    if (
      this.readyState === this.OPEN &&
      !encodeLaneMessage(this.lane, message).every((frame) => this.sendFrame(frame, urgent))
    ) {
      this.terminate()
    }
  }

  /** The whole message; null while more is to come, or once a bad frame closed the lane. */
  receive(frame: LaneFrame): string | Uint8Array | null {
    const read = this.assembler.add(
      frame,
      this.deviceId === null ? MAX_SIGN_IN_MESSAGE_BYTES : REMOTE_RUNTIME_MAX_INBOUND_FRAME_BYTES
    )
    if (read.kind === 'invalid') {
      this.close(1009)
    }
    return read.kind === 'message' ? read.message : null
  }

  close(code = 1000, reason = ''): void {
    if (this.readyState === this.OPEN) {
      // Behind this lane's own frames: a refusal's explanation goes out before its close.
      this.sendFrame(encodeLaneClose(this.lane, code, reason), this.waitingOrdinary === 0)
      this.end(code, reason)
    }
  }

  terminate(): void {
    this.close(1006)
  }

  /** The client or the link closed it: nothing is left to tell. */
  end(code: number, reason: string): void {
    if (this.readyState === this.OPEN) {
      this.readyState = this.CLOSED
      this.onEnd()
      this.emit('close', code, Buffer.from(reason))
    }
  }

  private sendFrame(frame: Uint8Array, urgent: boolean): boolean {
    const bytes = Math.max(frame.byteLength, MIN_COUNTED_FRAME_BYTES)
    const count = (change: number): void => {
      this.waiting += change
      this.linkWaiting.bytes += change
      this.waitingOrdinary += urgent ? 0 : change
    }
    count(bytes)
    let counted = true
    const onReleased = (): void => {
      if (counted) {
        counted = false
        count(-bytes)
      }
    }
    const sent = this.link.enqueueLaneFrame(frame, {
      priority: urgent ? 'high' : 'normal',
      sender: this,
      onReleased
    })
    if (!sent?.queued) {
      onReleased()
    }
    return sent?.accepted === true
  }
}

export function laneSocketOf(socket: unknown): LaneSocket | null {
  return socket instanceof LaneSocket ? socket : null
}

export function asWebSocket(lane: LaneSocket): WebSocket {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: LaneSocket implements every member the socket's channel and close paths use.
  return lane as unknown as WebSocket
}
