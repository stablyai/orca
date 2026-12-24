import {
  BinaryChannelOpcode,
  decodeBinaryChannelFrame,
  isBinaryChannelKind,
  isBinaryChannelNumber,
  MAX_OPEN_BINARY_CHANNELS
} from '../../../shared/remote-runtime/protocol/runtime-binary-channel'
import type { RemoteRuntimeClientError } from '../../../shared/remote-runtime/remote-runtime-client-error'
import {
  failure,
  unavailable,
  type RelayedPhone,
  type RelayLink
} from './mobile-desktop-relay-link'
import { RELAYED_STREAM_CARRIERS } from './relayed-stream-carriers'

type Lane = { link: RelayLink; requestIds: Set<string> }
const MAX_CLOSED_CHANNELS = 1024
type LaneRequest = { id: string; method: string; binaryChannel?: unknown }

/** The binary channels a paired desktop/web client's relayed requests opened, per client socket.
 *  Client frames on one go to that request's own host link, unchanged; nothing else crosses. */
export class RelayedBinaryLanes {
  private readonly bySocket = new Map<string, Map<number, Lane>>()
  // Channels each socket relayed that have closed: their late frames are dropped here, never
  // handed to this desktop's own streams (as runtime-binary-channels.ts keeps its closed ones).
  private readonly closedBySocket = new Map<string, Set<number>>()
  // One abort listener per link, however many lanes it carries.
  private readonly watchedLinks = new WeakSet<RelayLink>()
  // Channels a relayed request names while it is still being admitted and routed, per socket.
  private readonly expectedBySocket = new Map<string, Map<number, number>>()
  // Expected channels the client closed before any lane held them: their claims are refused.
  private readonly closedEarlyBySocket = new Map<string, Set<number>>()

  /** `endLink`: a frame the host socket refused (full queue, oversize) ends its link, as a
   *  refused request does, rather than dropping terminal input silently. */
  constructor(
    private readonly endLink: (link: RelayLink, error: RemoteRuntimeClientError) => void
  ) {}

  /** A refusal frame, before any link opens: a phone's binary-driven method has no input route,
   *  and a runtime client's needs a binary channel the relay can route. */
  refusal(phone: RelayedPhone, request: LaneRequest): string | null {
    const binaryDriven = RELAYED_STREAM_CARRIERS.get(request.method) === 'phone-binary-frames'
    const routable =
      phone.delegatedScope === 'runtime' && isBinaryChannelNumber(request.binaryChannel)
    return binaryDriven && !routable
      ? failure(
          request.id,
          'forbidden',
          `Method '${request.method}' is driven by binary frames, which the desktop relays only on a binary channel`
        )
      : null
  }

  /** Opens or joins the request's channel on its link; false (the client answered) when it may
   *  not. Phones' channels are left as they were: their frames never reach the host. */
  claim(link: RelayLink, request: LaneRequest): boolean {
    // Its stream was dropped before the claim: like a Close before the link opened, never sent.
    if (this.closedEarly(link, request)) {
      return false
    }
    const refusal = this.refuseClaim(link, request)
    if (refusal) {
      link.phone.reply(refusal, request.method)
    }
    return refusal === null
  }

  /** Marks a channel a relayed request will claim once routed; call the result when it is done.
   *  Clients close a stream's channel as soon as they drop it, even before the claim. */
  expect(connectionId: string, channel: unknown): () => void {
    if (!isBinaryChannelNumber(channel)) {
      return () => {}
    }
    const expected = this.expectedBySocket.get(connectionId) ?? new Map<number, number>()
    expected.set(channel, (expected.get(channel) ?? 0) + 1)
    this.expectedBySocket.set(connectionId, expected)
    let done = false
    return () => {
      const current = this.expectedBySocket.get(connectionId)
      if (done || !current) {
        return
      }
      done = true
      const left = (current.get(channel) ?? 1) - 1
      if (left > 0) {
        current.set(channel, left)
        return
      }
      current.delete(channel)
      this.closedEarlyBySocket.get(connectionId)?.delete(channel)
      if (current.size === 0) {
        this.expectedBySocket.delete(connectionId)
        this.closedEarlyBySocket.delete(connectionId)
      }
    }
  }

  /** Whether the client dropped a stream whose request is still being routed (see `expect`). */
  closedWhileRouting(connectionId: string, channel: unknown): boolean {
    return (
      isBinaryChannelNumber(channel) &&
      this.closedEarlyBySocket.get(connectionId)?.has(channel) === true
    )
  }

  /** The client socket closed: nothing of it is left to drop frames for. */
  forgetSocket(connectionId: string): void {
    this.closedBySocket.delete(connectionId)
    this.expectedBySocket.delete(connectionId)
    this.closedEarlyBySocket.delete(connectionId)
  }

  private closedEarly(link: RelayLink, request: LaneRequest): boolean {
    const channel = request.binaryChannel
    return (
      link.phone.delegatedScope === 'runtime' &&
      isBinaryChannelNumber(channel) &&
      !this.bySocket.get(link.phone.connectionId)?.has(channel) &&
      this.closedEarlyBySocket.get(link.phone.connectionId)?.has(channel) === true
    )
  }

  private refuseClaim(link: RelayLink, request: LaneRequest): string | null {
    const channel = request.binaryChannel
    if (channel === undefined || link.phone.delegatedScope !== 'runtime') {
      return null
    }
    const { connectionId } = link.phone
    const lanes = this.bySocket.get(connectionId) ?? new Map<number, Lane>()
    if (!isBinaryChannelNumber(channel)) {
      return failure(request.id, 'invalid_argument', 'Binary channel must be from 1 to 2^32-1.')
    }
    const lane = lanes.get(channel)
    if (lane && lane.link !== link) {
      return failure(request.id, 'invalid_argument', 'That binary channel carries another host.')
    }
    if (!lane && lanes.size >= MAX_OPEN_BINARY_CHANNELS) {
      return failure(request.id, 'invalid_argument', 'Too many binary channels are open.')
    }
    if (!lane) {
      lanes.set(channel, { link, requestIds: new Set([request.id]) })
      this.bySocket.set(connectionId, lanes)
      link.channels.add(channel)
      this.closedBySocket.get(connectionId)?.delete(channel)
      if (!this.watchedLinks.has(link)) {
        this.watchedLinks.add(link)
        link.abortController.signal.addEventListener('abort', () => this.dropLink(link), {
          once: true
        })
      }
    } else {
      lane.requestIds.add(request.id)
    }
    link.replies.onFinish(request.id, () => this.finished(link, request.id))
    return null
  }

  /** True when the frame was a client's relayed channel frame: it went to that lane's link only. */
  route(connectionId: string, bytes: Uint8Array<ArrayBufferLike>): boolean {
    const lanes = this.bySocket.get(connectionId)
    const closed = this.closedBySocket.get(connectionId)
    const expected = this.expectedBySocket.get(connectionId)
    if ((!lanes && !closed && !expected) || !isBinaryChannelKind(bytes)) {
      return false
    }
    const frame = decodeBinaryChannelFrame(bytes)
    const lane = frame ? lanes?.get(frame.channel) : undefined
    // Also when a lane held it: a request still being routed must not reopen a closed stream.
    if (frame?.opcode === BinaryChannelOpcode.Close) {
      this.noteEarlyClose(connectionId, frame.channel)
    }
    if (!frame || !lane) {
      return frame !== null && closed?.has(frame.channel) === true
    }
    // Before its link opens a stream has nothing to drive; the host answers its request first.
    if (lane.link.socket?.sendBinary(bytes) === false) {
      this.endLink(
        lane.link,
        unavailable('The server connection could not take the terminal input.')
      )
      return true
    }
    if (frame.opcode === BinaryChannelOpcode.Close) {
      this.drop(connectionId, frame.channel)
    }
    return true
  }

  private noteEarlyClose(connectionId: string, channel: number): void {
    if (!this.expectedBySocket.get(connectionId)?.has(channel)) {
      return
    }
    const closedEarly = this.closedEarlyBySocket.get(connectionId) ?? new Set<number>()
    closedEarly.add(channel)
    this.closedEarlyBySocket.set(connectionId, closedEarly)
  }

  /** The request never reached the host (preflight answered it, or its link went stale). */
  release(link: RelayLink, requestId: string): void {
    this.finished(link, requestId)
  }

  private finished(link: RelayLink, requestId: string): void {
    for (const [channel, lane] of this.bySocket.get(link.phone.connectionId) ?? []) {
      if (lane.link === link && lane.requestIds.delete(requestId) && lane.requestIds.size === 0) {
        this.drop(link.phone.connectionId, channel)
      }
    }
  }

  private dropLink(link: RelayLink): void {
    for (const [channel, lane] of this.bySocket.get(link.phone.connectionId) ?? []) {
      if (lane.link === link) {
        this.drop(link.phone.connectionId, channel)
      }
    }
  }

  private drop(connectionId: string, channel: number): void {
    const closed = this.closedBySocket.get(connectionId) ?? new Set<number>()
    // Bounded like the host's own record: the oldest closed channel is forgotten first.
    if (closed.size >= MAX_CLOSED_CHANNELS) {
      closed.delete(closed.values().next().value!)
    }
    closed.add(channel)
    this.closedBySocket.set(connectionId, closed)
    const lanes = this.bySocket.get(connectionId)
    lanes?.get(channel)?.link.channels.delete(channel)
    lanes?.delete(channel)
    if (lanes?.size === 0) {
      this.bySocket.delete(connectionId)
    }
  }
}

/** A host frame for the link's client, or null to drop it. A runtime client's channel frames pass
 *  only on channels its own requests opened through this link; terminal frames are renumbered. */
export function relayedHostBinary(
  link: RelayLink,
  bytes: Uint8Array<ArrayBufferLike>
): Uint8Array<ArrayBufferLike> | null {
  if (link.phone.delegatedScope === 'runtime' && isBinaryChannelKind(bytes)) {
    const frame = decodeBinaryChannelFrame(bytes)
    return frame && link.channels.has(frame.channel) ? bytes : null
  }
  return link.replies.binary(bytes)
}

/** Whether a relayed request's channel is still open: a client Close before its link opened
 *  cancels the queued request, which then never goes up. */
export function relayedLaneOpen(link: RelayLink, request: LaneRequest): boolean {
  const channel = request.binaryChannel
  return channel === undefined || link.phone.delegatedScope !== 'runtime'
    ? true
    : isBinaryChannelNumber(channel) && link.channels.has(channel)
}
