import type WebSocket from 'ws'
import type { OrcaCloudAuthConfig } from '../../../orca-profiles/cloud-auth/profile-cloud-auth-config'
import type { MobileRelayStatusPublisher } from '../../../../shared/remote-runtime/relay/mobile-relay-status'
import type { E2EEKeypair } from '../../rpc/server/pairing/e2ee-keypair'
import type { MobileSocketWiring } from '../../rpc/mobile/mobile-socket-wiring'
import type { RelayHostCloseReason } from '../../../../shared/remote-runtime/relay/relay-host-close-reason'
import type { RelayRegion } from '../region-selection/relay-region-probe'
import type {
  RelayRegionDecision,
  RelayRegionWindow
} from '../region-selection/relay-region-correction-protocol'

export type RelayIdentity = {
  userId: string
  profileId: string
  organizationId: string
}

// Carry auth refusal through broker-first closure so phones retain the cause.
export type RelayAccessTokenRefresh =
  | { accessToken: string }
  | { accessToken: null; hostCloseReason?: RelayHostCloseReason }

export type RelaySessionBrokerOptions = {
  authConfig: OrcaCloudAuthConfig
  accessToken: string
  identity: RelayIdentity
  keypair: E2EEKeypair
  appVersion: string
  mobileSocketWiring: MobileSocketWiring
  isCurrent: () => boolean
  /** `authOrigin`: refresh the session through this director-provided origin, not the auth base. */
  refreshAccessToken: (authOrigin?: string) => Promise<RelayAccessTokenRefresh>
  /** The broker gave up on token refresh and closed; its owner should reconcile now, not at a tick. */
  onSelfClose?: () => void
  resolvePreferredRegion?: () => Promise<RelayRegion | undefined>
  measureRegionDecision?: (window: RelayRegionWindow) => Promise<RelayRegionDecision>
  onAssignedCellActive?: (cellUrl: string) => void
  /** `cellUrl` is absent whenever the host holds no active assignment. */
  onStatus: MobileRelayStatusPublisher
  fetch?: typeof globalThis.fetch
  createControlSocket?: (url: string, relayJwt: string) => WebSocket
  createDataSocket?: (url: string, headers?: Record<string, string>) => WebSocket
  random?: () => number
  now?: () => number
}

export class StaleRelayBrokerError extends Error {
  constructor() {
    super('stale_relay_broker')
  }
}
