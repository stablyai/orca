// What carries a device's socket, and what the wiring keeps of one that signed in.
import type { WebSocket } from 'ws'
import type { RuntimeCapability } from '#shared/remote-runtime/protocol/protocol-version'
import type { RuntimeClientCapabilities } from '../callers/runtime-client-capabilities'
import type { E2EEAuthenticatedDevice } from '../server/mobile-e2ee-authenticated-device'
import type { BotShareGrant } from '../server/pairing/bot-share-device-store'
import type { DirectSocketSource } from '../transports/websocket/ws-transport'

export type MobileSocketPayload = string | Uint8Array<ArrayBufferLike>

/** The link a lane is on: whose share it signed in as, and which others are on its lanes. */
export type LaneCarrier = {
  deviceId: string
  share: BotShareGrant
  hasSignedIn: (deviceId: string) => boolean
}

export type MobileSocketTransportMetadata =
  | DirectSocketSource
  | {
      transport: 'relay'
      relayHostId: string
      relayDeviceId: string
      basisConnId: string
      credentialKind: 'invite' | 'resume'
      /** Set for a lane of another share's link (relay-link-lanes.ts). */
      carrier?: LaneCarrier
    }

export type MobileSocketTransport = {
  onMessage(
    handler: (
      message: MobileSocketPayload,
      reply: (response: string) => void,
      ws: WebSocket
    ) => void
  ): void
  onConnectionClose(
    handler: (clientId: string | null, ws: WebSocket, hasOtherConnections: boolean) => void
  ): void
  setPreAuthProgressCheck?(acceptedHello: (ws: WebSocket) => boolean): void
  setClientId(ws: WebSocket, clientId: string): void
  terminateClientConnections(clientId: string): number
}

export type AuthenticatedMobileSocket = {
  ws: WebSocket
  connectionId: string
  device: E2EEAuthenticatedDevice
  // Why: a device-key registration proves possession over this exact connection.
  transcriptHashB64: string | null
  clientCapabilities: readonly RuntimeCapability[]
  capabilitySource?: RuntimeClientCapabilities
  transport: MobileSocketTransportMetadata
}
