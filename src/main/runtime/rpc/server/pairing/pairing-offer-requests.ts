/** Pairing offers requested by this host's owner: the desktop's Settings and `orca pair` mint the same offers. */
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import type { MobilePairingConnectionMode } from '#shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import type { MobileRelayMintFailure } from '#shared/remote-runtime/relay/mobile-relay-mint-failure'
import type { PairingAdminRpcContext } from '../../core'
import type { DesktopPairingNotification } from '#shared/remote-runtime/pairing/desktop-pairing-notification'
import type {
  PairingCreateOfferParams,
  PairingCreateOfferResult
} from '#shared/remote-runtime/pairing/pairing-create-offer-contract'
import { classifyRemotePairingHostname } from '#shared/remote-runtime/pairing/remote-pairing-address'
import type { RuntimePairingReach } from '#shared/remote-runtime/pairing/runtime-pairing-reach'
import { renderServePairingQr } from '../../../../server/serve-pairing-output'
import { NETWORK_EXPOSURE_FAILED_GUIDANCE } from './network/network-exposure-guidance'
import { resolveAdvertisedPairingHostname } from './network/pairing-endpoint'
import {
  getDefaultPairingAddress,
  pinnedListenerAddress,
  type DefaultRouteInterfaceLookup
} from './network/pairing-network-interfaces'
import type { RuntimeDeviceGrant } from '../../callers/rpc-method-permission'
import type { OrcaRuntimeRpcServer } from '../runtime-rpc'
import {
  pairingUnavailable,
  RELAY_PAIRING_REQUEST_SUPERSEDED,
  WS_BIND_HOST_LOOPBACK,
  type MobilePairingOfferAvailable,
  type PairingOfferUnavailable
} from '../runtime-rpc-pairing-types'
import { getWindowsDefaultRouteInterfaceNames } from './network/windows-default-route-interfaces'

export type PairingOfferServer = Pick<
  OrcaRuntimeRpcServer,
  | 'createMobilePairingOffer'
  | 'createPairingOffer'
  | 'ensureNetworkExposure'
  | 'getBoundWebSocketHost'
  | 'getNetworkExposureBindHost'
>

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
  lookup: DefaultRouteInterfaceLookup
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
    isCurrent?: () => boolean
    rotate?: boolean
    rotateFromDeviceId?: string
    // Unset leaves the offer without an expiry, as headless serve/orcad mint today.
    offerTtlMs?: number
    createdByDeviceId?: string
  },
  lookup: DefaultRouteInterfaceLookup = getWindowsDefaultRouteInterfaceNames
): Promise<
  | PairingOfferUnavailable
  | (Omit<MobilePairingOfferAvailable, 'endpoint'> & { endpoint: string | null })
> {
  const relayOnly = args.connectionMode !== 'local-only' && args.localPath === false
  const ip = relayOnly ? null : await pairingAddress(server, args.address, lookup)
  if (args.isCurrent?.() === false) {
    return RELAY_PAIRING_REQUEST_SUPERSEDED
  }
  // Relay works without a direct candidate; LAN-only must refuse when none is usable.
  if (!ip && args.connectionMode === 'local-only') {
    return noPairingAddress(server, 'mobile')
  }
  // Reuse never-scanned tokens until explicit rotation; authenticated entries remain independent.
  const offer = await server.createMobilePairingOffer({
    address: ip,
    isCurrent: args.isCurrent,
    connectionMode: args.connectionMode,
    // A Relay offer with no direct candidate advertises nothing a phone could dial, so it never
    // widens the listener beyond loopback for it, now or at a later launch (#36632, #53751).
    ...(ip ? {} : { exposure: 'as-bound' as const, reach: 'relay' as const }),
    rotate: args.rotate,
    rotateFromDeviceId: args.rotateFromDeviceId,
    name: `Mobile ${new Date().toLocaleDateString()}`,
    offerTtlMs: args.offerTtlMs,
    createdByDeviceId: args.createdByDeviceId
  })
  if (!offer.available) {
    return offer
  }
  // Unadvertised loopback fallback points at the scanning device; omit it from UI endpoints.
  return { ...offer, endpoint: ip ? offer.endpoint : null }
}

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
  const ip = await pairingAddress(server, args.address, lookup)
  if (!ip) {
    return noPairingAddress(server, 'runtime')
  }
  // Widen before advertising remote reach; this-computer intent must not trigger the irreversible widening (STA-2370).
  const thisComputerOnly = servesThisComputerOnly(args.reach, ip)
  if (!thisComputerOnly) {
    try {
      await server.ensureNetworkExposure()
    } catch (error) {
      console.error(
        '[mobile] Network exposure failed while creating a runtime pairing offer:',
        error
      )
      return pairingUnavailable('network_exposure_failed', NETWORK_EXPOSURE_FAILED_GUIDANCE)
    }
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
        ...(offer.relayFailure
          ? ({ relayFailure: offer.relayFailure } satisfies AddedReplyField<
              Extract<PairingCreateOfferResult, { available: false }>,
              'relayFailure'
            >)
          : {})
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
  let address = params.address
  if (params.reach === 'this-computer') {
    // A fixed listener may answer only on another loopback address, such as ::1.
    const host = server.getNetworkExposureBindHost()
    address ??= pinnedListenerAddress(host) === undefined ? WS_BIND_HOST_LOOPBACK : host
    if (!servesThisComputerOnly(params.reach, address)) {
      return pairingUnavailable(
        'invalid_advertised_endpoint',
        params.address === undefined
          ? 'This Orca is bound to a network address. Use --address with a local forward or start Orca on loopback.'
          : 'Use a loopback address such as 127.0.0.1 with --this-computer.'
      )
    }
  }
  const offer = await requestRuntimePairingOffer(
    server,
    {
      address,
      reach: params.reach,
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
  return {
    listDevices: args.listDevices,
    revokeDevice: args.revokeDevice,
    create: async (params, createdByDeviceId, createdByClientInstanceId) => {
      const offer = await createOwnerPairingOffer(args.server, params, undefined, createdByDeviceId)
      if (offer.available) {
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
