import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcAnyMethodDeclaration } from '../core'
import type { DeviceRegistry } from './pairing/device-registry'
import type { BotShareDeviceStore } from './pairing/bot-share-device-store'
import type { E2EEKeypair } from './pairing/e2ee-keypair'
import type { MobileSocketTransportMetadata } from '../mobile/mobile-socket-wiring'
import type { ServeNetworkSourceOptions } from './serve-network-source-policy'
import type { PairingRelay } from '../../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import type { MobilePairingConnectionMode } from '../../../../shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import type { RuntimePairingReach } from '../../../../shared/remote-runtime/pairing/runtime-pairing-reach'
import type { MobileRelayMintFailure } from '../../../../shared/remote-runtime/relay/mobile-relay-mint-failure'
import type {
  DeviceCredentialInstalled,
  PairingGetEndpointsParams,
  PairingGetEndpointsResult,
  PairingProvisionRelayParams
} from '../../../../shared/remote-runtime/relay/mobile-relay-credential-contract'
import type {
  RelayDeviceBinding,
  RelayRevokeOutboxItem
} from '../../mobile-cloud-relay/pairing/relay-revoke-outbox'
import type { PairingOfferUnavailableReason } from '../../../../shared/remote-runtime/orcad-distribution/orcad-health-types'
import {
  hasRawControlCharacters,
  isBrowserLinkAllowedForUrl,
  isRuntimePairingHttpsOnlyEnabled,
  isWellFormedText,
  type BrowserLinkUnavailableReason
} from '../../../../shared/remote-runtime/pairing/browser-link-https-policy'
import type { DeviceScope } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

export const DEFAULT_WS_PORT = 6768

// Unpaired desktop starts on loopback; explicit network pairing or serve may expose interfaces (STA-2370).
export const WS_BIND_HOST_LOOPBACK = '127.0.0.1'
export const WS_BIND_HOST_ALL_INTERFACES = '0.0.0.0'

// Bracket IPv6 or new URL cannot parse the advertised endpoint.
export function formatWsEndpoint(host: string, port: number): string {
  return `ws://${host.includes(':') ? `[${host}]` : host}:${port}`
}

export type OrcaRuntimeRpcServerOptions = {
  runtime: OrcaRuntimeService
  userDataPath: string
  pid?: number
  platform?: NodeJS.Platform
  enableWebSocket?: boolean
  wsPort?: number
  // Explicit serve pins precede persisted fallback ports (#8535).
  preferPinnedWsPort?: boolean
  // Strict port pins refuse occupied ports instead of silently moving (#26603).
  requirePinnedWsPort?: boolean
  // Only explicit serve opt-in and E2E expose at startup; desktop widens when network pairing requires it (STA-2370).
  exposeNetworkByDefault?: boolean
  /** Explicit address pins govern the whole process: override startup exposure and reconnect defaults, and refuse pairing-time widening. Loopback must survive pairing and restart. */
  pinnedBindHost?: string
  // `orca serve` only: refuse public source addresses unless allowed (desktop listeners never filter).
  serveNetworkSources?: ServeNetworkSourceOptions
  onRemoteRuntimeClientReady?: {
    notify: () => void
    includeForwardedPairings: boolean
  }
  webClientRoot?: string
  // Test-only timing overrides; production keeps design §3.1 defaults.
  keepaliveIntervalMs?: number
  longPollCap?: number
  /** An update candidate binds its endpoints but answers nothing until `openCommittedAdmission`. */
  fenceUntilCommitted?: boolean
  // Why: test-only override for the ownership reclaim cadence.
  metadataOwnershipPollMs?: number
  // Why: tests may inject inert protocol stages before production authorization registers them.
  methods?: readonly RpcAnyMethodDeclaration[]
}

export type { PairingOfferUnavailableReason }

export type PairingOfferUnavailable = {
  available: false
  reason: PairingOfferUnavailableReason
  guidance: string
  /** Present when an Anywhere mint refused to silently fall back to LAN-only. */
  relayFailure?: MobileRelayMintFailure
}

export type MobilePairingOfferArgs = {
  address?: string | null
  connectionMode?: MobilePairingConnectionMode
  name?: string
  rotate?: boolean
  offerTtlMs?: number
  createdByDeviceId?: string
  reach?: RuntimePairingReach
  // 'as-bound': advertise only what the listener answers now and never widen it.
  exposure?: 'widen' | 'as-bound'
}

export const RELAY_PAIRING_REQUEST_SUPERSEDED: PairingOfferUnavailable = {
  available: false,
  reason: 'relay_mint_failed',
  guidance: 'The Relay pairing request was replaced by a newer connection choice.',
  relayFailure: {
    code: 'relay_request_superseded',
    stage: 'binding_failed',
    message: 'Relay pairing request superseded'
  }
}

export type MobilePairingOfferAvailable = {
  available: true
  pairingUrl: string
  endpoint: string
  deviceId: string
  webClientUrl: string | null
  /** Null when the offer stays valid until scanned. */
  offerExpiresAt: number | null
  /** Mode the offer actually encodes. */
  connectionMode: MobilePairingConnectionMode
}

export type MobilePairingOffer = PairingOfferUnavailable | MobilePairingOfferAvailable

export type MobileRelayPairingOfferInFlight = {
  generation: number
  createdByDeviceId: string | undefined
  address: string | null
  reach: RuntimePairingReach
  rotate: boolean
  request: Promise<MobilePairingOffer>
}

export type PairingIdentityInitialization =
  | {
      ok: true
      deviceRegistry: DeviceRegistry
      botShareDevices: BotShareDeviceStore
      e2eeKeypair: E2EEKeypair
    }
  | { ok: false; failure: PairingOfferUnavailable }

export function pairingUnavailable(
  reason: PairingOfferUnavailableReason,
  guidance: string
): PairingOfferUnavailable {
  return { available: false, reason, guidance }
}

export const DEVICE_REGISTRY_UNAVAILABLE_GUIDANCE =
  'The pairing registry is unavailable. Verify that the Orca data directory is writable.'
export const E2EE_KEY_UNAVAILABLE_GUIDANCE =
  'The E2EE identity is unavailable. Verify that the Orca data directory is writable.'

export type MobileRelayPairingProvider = {
  createPairingRelay(
    relayDeviceId: string
  ): Promise<{ relay: PairingRelay; binding: RelayDeviceBinding }>
  onDeviceRevokeQueued(item: RelayRevokeOutboxItem): void
  onDemandStateChanged?(): void
  getEndpoints(
    context: MobilePairingConnectionContext,
    params: PairingGetEndpointsParams
  ): Promise<PairingGetEndpointsResult>
  provisionRelay(
    context: MobilePairingConnectionContext,
    params: PairingProvisionRelayParams
  ): Promise<DeviceCredentialInstalled>
}

export type MobilePairingConnectionContext = Readonly<{
  deviceId: string
  connectionId: string
  transport: MobileSocketTransportMetadata
}>

// Keepalive counts as traffic at both ends so long polls survive 30s/60s idle limits (design §3.1).

// Total by design: unsupported schemes and malformed endpoints reject as null instead
// of throwing or being coerced to http, so direct callers cannot mint a downgraded link.
export function createWebClientUrl(endpoint: string, pairingUrl: string): string | null {
  if (
    hasRawControlCharacters(endpoint) ||
    !isWellFormedText(endpoint) ||
    !isWellFormedText(pairingUrl)
  ) {
    return null
  }
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    return null
  }
  if (!url.hostname || url.username || url.password || url.hash || url.port === '0') {
    return null
  }
  if (url.protocol === 'wss:' || url.protocol === 'https:') {
    url.protocol = 'https:'
  } else if (url.protocol === 'ws:' || url.protocol === 'http:') {
    url.protocol = 'http:'
  } else {
    return null
  }
  url.pathname = webClientPathForEndpoint(url.pathname)
  url.search = ''
  // Credential-bearing pairing fragments stay out of proxy logs and Referer headers.
  try {
    url.hash = `pairing=${encodeURIComponent(pairingUrl)}`
  } catch {
    return null
  }
  return url.toString()
}

export function readPersistedRuntimePairingHttpsOnly(
  runtime: Pick<OrcaRuntimeService, 'requireStore'>
): boolean | 'unreadable' {
  try {
    const store = runtime.requireStore()
    return isRuntimePairingHttpsOnlyEnabled(
      store.getSettledRuntimePairingHttpsOnly
        ? store.getSettledRuntimePairingHttpsOnly()
        : store.getSettings().runtimePairingHttpsOnly
    )
  } catch {
    // Fail closed: an unknown policy must not release a plain-HTTP link.
    return 'unreadable'
  }
}

export function resolveRuntimeBrowserLink(args: {
  endpoint: string
  pairingUrl: string
  scope: DeviceScope
  httpsOnly: boolean | 'unreadable'
  webClientRoot?: string
}): { webClientUrl: string | null; browserLinkUnavailableReason?: BrowserLinkUnavailableReason } {
  if (!args.webClientRoot || args.scope !== 'runtime') {
    return { webClientUrl: null }
  }
  const webClientUrl = createWebClientUrl(args.endpoint, args.pairingUrl)
  if (!webClientUrl) {
    return { webClientUrl: null }
  }
  if (!isBrowserLinkAllowedForUrl(webClientUrl, args.httpsOnly !== false)) {
    return {
      webClientUrl: null,
      browserLinkUnavailableReason:
        args.httpsOnly === 'unreadable' ? 'https_only_unreadable' : 'https_only_required'
    }
  }
  return { webClientUrl }
}

export type CreatedPairingOffer = {
  available: true
  pairingUrl: string
  endpoint: string
  deviceId: string
  webClientUrl: string | null
  browserLinkUnavailableReason?: BrowserLinkUnavailableReason
  offerExpiresAt: number | null
}

export function webClientPathForEndpoint(pathname: string): string {
  if (!pathname || pathname === '/') {
    return '/web-index.html'
  }
  return `${pathname.replace(/\/$/, '')}/web-index.html`
}
