/** Pairing offers requested by this host's owner: the desktop's Settings and `orca pair` mint the same offers. */
import type { MobilePairingConnectionMode } from '../../../../../shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import type { MobileRelayMintFailure } from '../../../../../shared/remote-runtime/relay/mobile-relay-mint-failure'
import type { PairingAdminRpcContext } from '../../core'
import type { DesktopPairingNotification } from '../../../../../shared/remote-runtime/pairing/desktop-pairing-notification'
import type {
  PairingCreateOfferParams,
  PairingCreateOfferResult
} from '../../../../../shared/remote-runtime/pairing/pairing-create-offer-contract'
import { classifyRemotePairingHostname } from '../../../../../shared/remote-runtime/pairing/remote-pairing-address'
import type { RuntimePairingReach } from '../../../../../shared/remote-runtime/pairing/runtime-pairing-reach'
import { renderServePairingQr } from '../../../../server/serve-pairing-output'
import { NETWORK_EXPOSURE_FAILED_GUIDANCE } from './network/network-exposure-guidance'
import { resolveAdvertisedPairingHostname } from './network/pairing-endpoint'
import {
  getDefaultPairingAddress,
  pinnedListenerAddress,
  type DefaultRouteInterfaceLookup
} from './network/pairing-network-interfaces'
import type { RuntimeDeviceGrant } from '../../callers/rpc-method-permission'
import type { RuntimeRpcPairing } from '../runtime-rpc-pairing'
import {
  pairingUnavailable,
  type MobilePairingOffer,
  type MobilePairingOfferArgs,
  type PairingOfferUnavailable
} from '../runtime-rpc-pairing-types'
import { getWindowsDefaultRouteInterfaceNames } from './network/windows-default-route-interfaces'

export type PairingOfferServer = Pick<
  RuntimeRpcPairing,
  | 'capturePairingSession'
  | 'getNetworkExposureBindHost'
  | 'ensureNetworkExposure'
  | 'createPairingOffer'
> & {
  createMobilePairingOffer(args: MobilePairingOfferArgs): Promise<MobilePairingOffer>
}

const NO_PAIRING_ADDRESS_GUIDANCE =
  'No reachable network address is available for pairing. Connect to Wi‑Fi or Tailscale, or pick an address manually.'

const LOOPBACK_PINNED_GUIDANCE =
  'This Orca listens only on loopback, so nothing can dial it directly. Give an address that forwards to it, such as a tunnel or SSH port-forward.'

function isLoopbackPinned(server: PairingOfferServer): boolean {
  return pinnedListenerAddress(server.getNetworkExposureBindHost()) === null
}

function noPairingAddress(
  server: PairingOfferServer,
  scope: 'mobile' | 'runtime'
): PairingOfferUnavailable {
  if (!isLoopbackPinned(server)) {
    return pairingUnavailable('invalid_advertised_endpoint', NO_PAIRING_ADDRESS_GUIDANCE)
  }
  return pairingUnavailable(
    'invalid_advertised_endpoint',
    scope === 'mobile'
      ? `${LOOPBACK_PINNED_GUIDANCE} Or pair the phone through Orca Relay.`
      : LOOPBACK_PINNED_GUIDANCE
  )
}

// Only explicit this-computer intent plus a loopback address avoids widening; custom tunnel endpoints still need remote reach.
function servesThisComputerOnly(reach: RuntimePairingReach | undefined, address: string): boolean {
  if (reach !== 'this-computer') {
    return false
  }
  const hostname = resolveAdvertisedPairingHostname(address)
  return hostname !== null && classifyRemotePairingHostname(hostname) === 'loopback'
}

async function pairingAddress(
  server: PairingOfferServer,
  address: string | undefined,
  lookup?: DefaultRouteInterfaceLookup
): Promise<string | null> {
  // Explicit interfaces support overlay networks unreachable through the default LAN candidate.
  return address ?? (await getDefaultPairingAddress(server.getNetworkExposureBindHost(), lookup))
}

export async function requestMobilePairingOffer(
  server: PairingOfferServer,
  args: {
    address?: string
    connectionMode?: MobilePairingConnectionMode
    localPath?: boolean
    rotate?: boolean
    // Unset leaves the offer without an expiry, as headless serve/orcad mint today.
    offerTtlMs?: number
    createdByDeviceId?: string
  },
  lookup: DefaultRouteInterfaceLookup = getWindowsDefaultRouteInterfaceNames
): Promise<MobilePairingOffer> {
  const relayOnly = args.connectionMode !== 'local-only' && args.localPath === false
  return server.createMobilePairingOffer({
    connectionMode: args.connectionMode,
    rotate: args.rotate,
    offerTtlMs: args.offerTtlMs,
    createdByDeviceId: args.createdByDeviceId,
    name: `Mobile ${new Date().toLocaleDateString()}`,
    ...(relayOnly
      ? { address: null, exposure: 'as-bound', reach: 'relay' }
      : { address: args.address, defaultRoute: lookup })
  })
}

export async function resolveMobilePairingAddress(
  server: PairingOfferServer,
  args: MobilePairingOfferArgs
): Promise<MobilePairingOfferArgs | PairingOfferUnavailable> {
  const address = await pairingAddress(server, args.address ?? undefined, args.defaultRoute)
  if (address) {
    return { ...args, address }
  }
  // Without a direct candidate only Relay can pair, and it must never widen the listener.
  return args.connectionMode === 'local-only'
    ? noPairingAddress(server, 'mobile')
    : { ...args, address: null, exposure: 'as-bound', reach: 'relay' }
}

const stopped = pairingUnavailable('websocket_unavailable', 'Runtime RPC server is stopping')

export async function requestRuntimePairingOffer(
  server: PairingOfferServer,
  args: {
    address?: string
    rotate?: boolean
    reach?: RuntimePairingReach
    grants?: readonly RuntimeDeviceGrant[]
    offerTtlMs?: number
    createdByDeviceId?: string
  },
  lookup: DefaultRouteInterfaceLookup = getWindowsDefaultRouteInterfaceNames
): Promise<ReturnType<PairingOfferServer['createPairingOffer']>> {
  const current = server.capturePairingSession()
  const ip = await pairingAddress(server, args.address, lookup)
  if (!current()) {
    return stopped
  }
  if (!ip) {
    return noPairingAddress(server, 'runtime')
  }
  // Widen before advertising remote reach; this-computer intent must not trigger the irreversible widening (STA-2370).
  const thisComputerOnly = servesThisComputerOnly(args.reach, ip)
  if (!thisComputerOnly) {
    try {
      await server.ensureNetworkExposure(current)
    } catch (error) {
      console.error(
        '[mobile] Network exposure failed while creating a runtime pairing offer:',
        error
      )
      return pairingUnavailable('network_exposure_failed', NETWORK_EXPOSURE_FAILED_GUIDANCE)
    }
  }
  if (!current()) {
    return stopped
  }
  // Web/desktop runtime clients need full access instead of the phone allow-list.
  return server.createPairingOffer({
    address: ip,
    rotate: args.rotate,
    name: `Runtime ${new Date().toLocaleDateString()}`,
    scope: 'runtime',
    // Persist local reach so local authentication cannot expose the next launch to the LAN.
    reach: thisComputerOnly ? 'this-computer' : 'network',
    grants: args.grants,
    offerTtlMs: args.offerTtlMs,
    createdByDeviceId: args.createdByDeviceId
  })
}

// The terminal has no Relay notice: name the fix, and never suggest LAN to a loopback-only host.
function ownerRelayGuidance(
  failure: MobileRelayMintFailure | undefined,
  loopbackPinned: boolean
): string | null {
  if (!failure) {
    return null
  }
  if (failure.code === 'relay_signed_out') {
    return 'Orca Relay needs this host signed in to Orca. Run `orca auth login` here, then retry.'
  }
  if (failure.code === 'relay_not_entitled') {
    return 'Orca Relay isn’t included with the Orca account this host is signed in to.'
  }
  if (failure.stage === 'provider_missing') {
    return 'Orca Relay isn’t running on this host yet. Retry in a moment; `orca auth status` shows whether this host is signed in.'
  }
  return loopbackPinned ? 'Orca Relay could not create a pairing invite. Retry.' : null
}

export async function createOwnerPairingOffer(
  server: PairingOfferServer,
  params: PairingCreateOfferParams,
  lookup?: DefaultRouteInterfaceLookup,
  createdByDeviceId?: string
): Promise<PairingCreateOfferResult> {
  if (params.scope === 'mobile') {
    const offer = await requestMobilePairingOffer(
      server,
      {
        address: params.address,
        // Relay stays an explicit opt-in here, as on the desktop.
        connectionMode: params.relay ? 'automatic' : 'local-only',
        rotate: params.rotate,
        createdByDeviceId
      },
      lookup
    )
    if (!offer.available) {
      return {
        available: false,
        reason: offer.reason,
        guidance:
          ownerRelayGuidance(offer.relayFailure, isLoopbackPinned(server)) ?? offer.guidance,
        ...(offer.relayFailure ? { relayFailure: offer.relayFailure } : {})
      }
    }
    return {
      available: true,
      scope: 'mobile',
      pairingUrl: offer.pairingUrl,
      endpoint: offer.endpoint,
      deviceId: offer.deviceId,
      webClientUrl: offer.webClientUrl,
      connectionMode: offer.connectionMode,
      qr: await renderServePairingQr(offer.pairingUrl)
    }
  }
  const offer = await requestRuntimePairingOffer(
    server,
    {
      address: params.address,
      rotate: params.rotate,
      grants: params.grantDesktopControl ? ['desktop-control'] : [],
      createdByDeviceId
    },
    lookup
  )
  if (!offer.available) {
    return { available: false, reason: offer.reason, guidance: offer.guidance }
  }
  return {
    available: true,
    scope: 'runtime',
    pairingUrl: offer.pairingUrl,
    endpoint: offer.endpoint,
    deviceId: offer.deviceId,
    webClientUrl: offer.webClientUrl,
    connectionMode: null,
    qr: null
  }
}

export function createOwnerPairingAdminContext(args: {
  server: PairingOfferServer
  listDevices: PairingAdminRpcContext['listDevices']
  revokeDevice: PairingAdminRpcContext['revokeDevice']
  setOriginClientInstance: (deviceId: string, clientInstanceId: string) => void
  onOfferCreated: (notification: DesktopPairingNotification) => void
}): PairingAdminRpcContext {
  const current = args.server.capturePairingSession()
  return {
    listDevices: args.listDevices,
    revokeDevice: args.revokeDevice,
    create: async (params, createdByDeviceId, createdByClientInstanceId) => {
      if (!current()) {
        return stopped
      }
      const offer = await createOwnerPairingOffer(args.server, params, undefined, createdByDeviceId)
      if (offer.available && current()) {
        if (createdByClientInstanceId) {
          args.setOriginClientInstance(offer.deviceId, createdByClientInstanceId)
        }
        args.onOfferCreated({
          kind: 'cli-offer-created',
          deviceId: offer.deviceId,
          scope: offer.scope,
          createdAt: Date.now()
        })
      }
      return offer
    }
  }
}

// A rotation satisfies an ordinary read. A later rotation must invalidate a read’s token.
export function canJoinMobileRequest(
  active: MobilePairingOfferArgs,
  incoming: MobilePairingOfferArgs
): boolean {
  return (
    (active.connectionMode ?? 'automatic') === (incoming.connectionMode ?? 'automatic') &&
    active.chained === incoming.chained &&
    active.address === incoming.address &&
    active.defaultRoute === incoming.defaultRoute &&
    (active.reach ?? 'network') === (incoming.reach ?? 'network') &&
    (active.exposure ?? 'widen') === (incoming.exposure ?? 'widen') &&
    active.createdByDeviceId === incoming.createdByDeviceId &&
    active.name === incoming.name &&
    active.offerTtlMs === incoming.offerTtlMs &&
    (!incoming.rotate || active.rotate === true)
  )
}
