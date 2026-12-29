import type WebSocket from 'ws'
import type { E2EEKeypair } from '../../rpc/server/pairing/e2ee-keypair'
import type { MobileSocketWiring } from '../../rpc/mobile/mobile-socket-wiring'
import type { RelayIdentity } from '../session-lifecycle/relay-session-broker-contract'
import type { RelayAssignment } from '../director/relay-http-client'
import type { RelayServerClock } from '../director/relay-server-clock'
import type { RelayControlOrigin } from './relay-control-origin'
import type { RelayDrainMessage } from '../control-channel/relay-control-protocol'

export type RelayControlOriginOptions = {
  assignment: RelayAssignment
  relayJwt: string
  relayHostId: string
  identity: RelayIdentity
  keypair: E2EEKeypair
  appVersion: string
  serverClock?: RelayServerClock
  mobileSocketWiring: MobileSocketWiring
  createControlSocket?: (url: string, relayJwt: string) => WebSocket
  createDataSocket?: (url: string, headers?: Record<string, string>) => WebSocket
  onConnectionOwned: (connectionId: string, origin: RelayControlOrigin) => void
  onConnectionReleased: (connectionId: string, origin: RelayControlOrigin) => void
  onDrain: (origin: RelayControlOrigin, message: RelayDrainMessage) => void
  /** Repeated failures to open data dials: the control may be live while phones cannot attach. */
  onDataPathUnhealthy: (origin: RelayControlOrigin) => void
  onClose: (origin: RelayControlOrigin, code: number) => void
  onPendingChanged?: (origin: RelayControlOrigin) => void
  // Test seam: deterministic failover start jitter.
  random?: () => number
}
