// The host half of link lanes: a teammate's Orca holds one Relay link for every agent shared with it,
// and each lane of that link is a socket of its own to everything below, with its own handshake, key
// auth, grant and close. Which device may sign in on one is decided in mobile-socket-device-key.ts.
import type { WebSocket } from 'ws'
import {
  decodeLaneFrame,
  encodeLaneClose,
  isLaneKind,
  LaneOpcode,
  LINK_LANES_OFF_REASON,
  MAX_LANES_PER_LINK
} from '../../../../shared/remote-runtime/protocol/relay-link-lanes'
import type {
  AuthenticatedMobileSocket,
  MobileSocketTransport,
  MobileSocketTransportMetadata
} from './mobile-socket-transport'
import { asWebSocket, laneSocketOf, LaneSocket, type LaneLink } from './relay-link-lane-socket'

// Each opening costs this computer a key exchange, and a link has no other limit on them: a share
// that reconnects is far below this, a client that opens and closes in a loop is not.
const OPENING_REFILL_MS = 1_000

type LinkLanes = {
  lanes: Map<number, LaneSocket>
  waiting: { bytes: number }
  metadata: MobileSocketTransportMetadata
  /** Openings left; one returns each OPENING_REFILL_MS. */
  openings: number
  refilledAt: number
}

export class RelayLinkLanes implements MobileSocketTransport {
  private readonly byLink = new Map<WebSocket, LinkLanes>()
  private readonly metadataByLane = new Map<WebSocket, MobileSocketTransportMetadata>()
  private messageHandler: Parameters<MobileSocketTransport['onMessage']>[0] | null = null
  private closeHandler: Parameters<MobileSocketTransport['onConnectionClose']>[0] | null = null

  constructor(
    private readonly deps: {
      takesLanes: () => boolean
      onOpened: (ws: WebSocket, metadata: MobileSocketTransportMetadata) => void
      now?: () => number
    }
  ) {}

  onMessage(handler: Parameters<MobileSocketTransport['onMessage']>[0]): void {
    this.messageHandler = handler
  }

  onConnectionClose(handler: Parameters<MobileSocketTransport['onConnectionClose']>[0]): void {
    this.closeHandler = handler
  }

  setClientId(ws: WebSocket, clientId: string): void {
    const lane = laneSocketOf(ws)
    if (lane) {
      lane.deviceId = clientId
    }
  }

  /** Ends the device's lanes and nothing else on their links. */
  terminateClientConnections(clientId: string): number {
    const lanes = this.lanesOf(clientId)
    lanes.forEach((lane) => lane.terminate())
    return lanes.length
  }

  metadataFor(ws: WebSocket): MobileSocketTransportMetadata {
    const metadata = this.metadataByLane.get(ws)
    if (!metadata) {
      throw new Error('unknown_lane')
    }
    return metadata
  }

  /** Lanes are turned off: every one ends now, and its share asks on a link of its own. */
  closeAll(): void {
    for (const { lanes } of this.byLink.values()) {
      Array.from(lanes.values()).forEach((lane) => lane.close(1013, LINK_LANES_OFF_REASON))
    }
  }

  /** Takes a lane frame off a signed-in link; false for bytes that aren't one, or a link that carries none. */
  route(socket: AuthenticatedMobileSocket, bytes: Uint8Array, link: LaneLink): boolean {
    if (!isLaneKind(bytes)) {
      return false
    }
    // Turned off, only a link that had lanes still hears so; on any other these are unknown bytes.
    const on = this.deps.takesLanes() ? this.lanesOn(socket) : this.byLink.get(socket.ws)
    if (!on) {
      return false
    }
    const frame = decodeLaneFrame(bytes)
    if (!frame) {
      return true
    }
    if (frame.opcode === LaneOpcode.Open) {
      this.open(on, frame.lane, link)
      return true
    }
    const lane = on.lanes.get(frame.lane)
    if (!lane) {
      return true
    }
    if (frame.opcode === LaneOpcode.Close) {
      lane.end(1000, '')
      return true
    }
    const message = lane.receive(frame)
    if (message !== null) {
      this.messageHandler?.(message, (reply) => lane.send(reply), asWebSocket(lane))
    }
    return true
  }

  /** The link closed, so every lane on it did. */
  closeLink(ws: WebSocket): void {
    for (const lane of Array.from(this.byLink.get(ws)?.lanes.values() ?? [])) {
      lane.end(1006, '')
    }
    this.byLink.delete(ws)
  }

  private open(on: LinkLanes, number: number, link: LaneLink): void {
    if (on.lanes.has(number)) {
      return
    }
    if (!this.deps.takesLanes()) {
      link.enqueueLaneFrame(encodeLaneClose(number, 1013, LINK_LANES_OFF_REASON), {
        priority: 'high'
      })
      return
    }
    if (on.lanes.size >= MAX_LANES_PER_LINK || !this.takeOpening(on)) {
      link.enqueueLaneFrame(encodeLaneClose(number, 1013, 'No more lanes'), { priority: 'high' })
      return
    }
    const lane: LaneSocket = new LaneSocket(number, link, on.waiting, () => {
      on.lanes.delete(number)
      this.metadataByLane.delete(asWebSocket(lane))
      const { deviceId } = lane
      const others = deviceId !== null && this.lanesOf(deviceId).length > 0
      this.closeHandler?.(deviceId, asWebSocket(lane), others)
    })
    on.lanes.set(number, lane)
    this.metadataByLane.set(asWebSocket(lane), on.metadata)
    this.deps.onOpened(asWebSocket(lane), on.metadata)
  }

  /** Null unless it is a teammate's own desktop on its own Relay connection: never a lane itself. */
  private lanesOn({ device, transport, ws }: AuthenticatedMobileSocket): LinkLanes | null {
    const known = this.byLink.get(ws)
    if (known) {
      return known
    }
    const { botShare, deviceId } = device
    if (
      transport.transport !== 'relay' ||
      transport.carrier ||
      !botShare ||
      device.scope !== 'runtime'
    ) {
      return null
    }
    const lanes = new Map<number, LaneSocket>()
    const on: LinkLanes = {
      lanes,
      waiting: { bytes: 0 },
      metadata: {
        ...transport,
        carrier: {
          deviceId,
          share: botShare,
          hasSignedIn: (id) => Array.from(lanes.values()).some((lane) => lane.deviceId === id)
        }
      },
      openings: MAX_LANES_PER_LINK,
      refilledAt: this.now()
    }
    this.byLink.set(ws, on)
    return on
  }

  private takeOpening(on: LinkLanes): boolean {
    const refills = Math.floor((this.now() - on.refilledAt) / OPENING_REFILL_MS)
    on.openings = Math.min(MAX_LANES_PER_LINK, on.openings + refills)
    on.refilledAt += refills * OPENING_REFILL_MS
    if (on.openings === 0) {
      return false
    }
    on.openings -= 1
    return true
  }

  private now(): number {
    return (this.deps.now ?? (() => performance.now()))()
  }

  private lanesOf(deviceId: string): LaneSocket[] {
    return Array.from(this.byLink.values()).flatMap(({ lanes }) =>
      Array.from(lanes.values()).filter((lane) => lane.deviceId === deviceId)
    )
  }
}
