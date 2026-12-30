/** Chained mobile pairing offers minted on behalf of an already-paired caller (a relayed phone or
 *  a paired desktop). Never widens the listener (STA-2370); revoking the caller revokes the offer. */
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import type {
  DelegatedPhoneServerOfferParams,
  DelegatedPhoneServerOfferResult
} from '../../../../../shared/remote-runtime/pairing/delegated-phone-server-offer-contract'
import type {
  PairedDesktopCreateMobileOfferParams,
  PairedDesktopListMobileResult,
  PairedDesktopMobileOfferResult,
  PairedDesktopRevokeMobileResult
} from '../../../../../shared/remote-runtime/pairing/paired-desktop-mobile-offer-contract'
import { classifyRemotePairingHostname } from '../../../../../shared/remote-runtime/pairing/remote-pairing-address'
import { isPairingWildcardHostname } from '#shared/remote-runtime/pairing/pairing-url'
import type { MobilePairingOffer, PairingOfferUnavailable } from '../runtime-rpc-pairing-types'
import { isPairedMobileDevice, type DeviceEntry } from './device-entry'
import { resolveAdvertisedPairingHostname } from './network/pairing-endpoint'
import {
  getDefaultPairingAddress,
  pinnedListenerAddress,
  type DefaultRouteInterfaceLookup
} from './network/pairing-network-interfaces'
import type { OrcaRuntimeRpcServer } from '../runtime-rpc'

// Unscanned chained offers expire quickly so a leaked QR stops working on its own.
const DELEGATED_OFFER_TTL_MS = 10 * 60 * 1000

const NO_LAN_ROUTE_GUIDANCE =
  'This server only listens on itself, so your phone can’t reach it on your network. Pair your phone with Orca Relay on your computer, or open this server to your network.'

const DESKTOP_NO_LAN_ROUTE_GUIDANCE =
  'This host only listens on itself, so your phone can’t reach it on your local network. Use Orca Relay instead.'

const NO_ROUTE_GUIDANCE =
  'Sign this server in to Orca so your phone can reach it through Orca Relay while your computer sleeps.'

export type ChainedOfferServer = Pick<
  OrcaRuntimeRpcServer,
  | 'createMobilePairingOffer'
  | 'getBoundWebSocketHost'
  | 'getDeviceRegistry'
  | 'discardPendingMobilePairingDevice'
> & { pairingAddress: string | null }

export async function createDelegatedPhoneServerOffer(
  server: ChainedOfferServer,
  caller: DeviceEntry,
  params: DelegatedPhoneServerOfferParams,
  lookup?: DefaultRouteInterfaceLookup
): Promise<DelegatedPhoneServerOfferResult> {
  const offered = await createChainedMobileOffer(
    server,
    caller,
    {
      connectionMode: params.connectionMode ?? 'local-only',
      name: caller.name,
      fallbackToLocalOnRelayFailure: true,
      noLanGuidance: NO_LAN_ROUTE_GUIDANCE,
      revokedGuidance: 'This phone was unpaired.'
    },
    lookup
  )
  if (!offered.available) {
    return { available: false, reason: offered.reason, guidance: offered.guidance }
  }
  return {
    available: true,
    pairingUrl: offered.pairingUrl,
    deviceId: offered.deviceId,
    connectionMode: offered.connectionMode
  }
}

export async function createPairedDesktopMobileOffer(
  server: ChainedOfferServer,
  caller: DeviceEntry,
  params: PairedDesktopCreateMobileOfferParams,
  lookup?: DefaultRouteInterfaceLookup,
  originClientInstanceId?: string
): Promise<PairedDesktopMobileOfferResult> {
  const offered = await createChainedMobileOffer(
    server,
    caller,
    {
      connectionMode: params.connectionMode,
      rotate: params.rotate,
      pairingAddress: server.pairingAddress,
      name: `Mobile ${new Date().toLocaleDateString()}`,
      fallbackToLocalOnRelayFailure: false,
      noLanGuidance: DESKTOP_NO_LAN_ROUTE_GUIDANCE,
      revokedGuidance: 'This computer’s pairing was revoked.'
    },
    lookup
  )
  if (offered.available && originClientInstanceId) {
    const registry = server.getDeviceRegistry()
    if (registry?.getDevice(offered.deviceId)?.originClientInstanceId !== originClientInstanceId) {
      registry?.setOriginClientInstance(offered.deviceId, originClientInstanceId)
    }
  }
  return offered
}

// `orca serve --pairing-address 127.0.0.1` suits a tunnel on the client's machine, never a phone.
function phoneDialableAddress(address: string | null | undefined): string | null {
  const hostname = resolveAdvertisedPairingHostname(address)
  return address &&
    hostname !== null &&
    !isPairingWildcardHostname(hostname) &&
    classifyRemotePairingHostname(hostname) !== 'loopback'
    ? address
    : null
}

async function createChainedMobileOffer(
  server: ChainedOfferServer,
  caller: DeviceEntry,
  options: {
    connectionMode: 'automatic' | 'local-only'
    rotate?: boolean
    pairingAddress?: string | null
    name: string
    fallbackToLocalOnRelayFailure: boolean
    noLanGuidance: string
    revokedGuidance: string
  },
  lookup?: DefaultRouteInterfaceLookup
): Promise<PairedDesktopMobileOfferResult> {
  // STA-2370: never widen for a chained offer. A direct route only when the listener already answers off this host.
  const bound = server.getBoundWebSocketHost()
  const address =
    bound !== null && pinnedListenerAddress(bound) !== null
      ? (phoneDialableAddress(options.pairingAddress) ??
        (await getDefaultPairingAddress(bound, lookup)))
      : null
  const offer = {
    address,
    name: options.name,
    rotate: options.rotate,
    offerTtlMs: DELEGATED_OFFER_TTL_MS,
    createdByDeviceId: caller.deviceId,
    // The caller's reach, so this pairing never makes a restart bind every interface.
    reach: caller.pairingReach ?? 'network',
    exposure: 'as-bound'
  } as const
  const offered = await mintOffer(server, offer, address, options)
  // Revoked while the offer was minted: the cascade already ran and would never reach it.
  if (offered.available && !server.getDeviceRegistry()?.getDevice(caller.deviceId)) {
    server.discardPendingMobilePairingDevice(offered.deviceId)
    return { available: false, reason: 'revoked', guidance: options.revokedGuidance }
  }
  return offered
}

async function mintOffer(
  server: Pick<OrcaRuntimeRpcServer, 'createMobilePairingOffer'>,
  offer: Omit<Parameters<OrcaRuntimeRpcServer['createMobilePairingOffer']>[0], 'connectionMode'>,
  address: string | null,
  options: {
    connectionMode: 'automatic' | 'local-only'
    fallbackToLocalOnRelayFailure: boolean
    noLanGuidance: string
  }
): Promise<PairedDesktopMobileOfferResult> {
  const direct = address !== null
  if (options.connectionMode === 'automatic') {
    // The server's own Relay sign-in and team policy decide whether it can mint here.
    const relayed = await server.createMobilePairingOffer({ ...offer, connectionMode: 'automatic' })
    // A newer request took the mint's turn: retrying beats a LAN-only pairing that refuses Relay.
    if (
      relayed.available ||
      !options.fallbackToLocalOnRelayFailure ||
      !address ||
      relayed.relayFailure?.code === 'relay_request_superseded'
    ) {
      return answer(relayed, direct)
    }
  }
  if (!address) {
    return {
      available: false,
      reason: 'no_route',
      guidance: options.connectionMode === 'automatic' ? NO_ROUTE_GUIDANCE : options.noLanGuidance
    }
  }
  return answer(
    await server.createMobilePairingOffer({ ...offer, connectionMode: 'local-only' }),
    true
  )
}

function answer(offer: MobilePairingOffer, direct: boolean): PairedDesktopMobileOfferResult {
  if (!offer.available) {
    return {
      available: false,
      reason: offer.reason,
      guidance: phoneGuidance(offer),
      ...(offer.relayFailure
        ? ({ relayFailure: offer.relayFailure } satisfies AddedReplyField<
            Extract<PairedDesktopMobileOfferResult, { available: false }>,
            'relayFailure'
          >)
        : {})
    }
  }
  return {
    available: true,
    pairingUrl: offer.pairingUrl,
    deviceId: offer.deviceId,
    connectionMode: offer.connectionMode,
    direct,
    offerExpiresAt: offer.offerExpiresAt
  }
}

// The caller can act on the server's Relay sign-in; anything else is worth one more try.
function phoneGuidance(offer: PairingOfferUnavailable): string {
  switch (offer.relayFailure?.code) {
    case undefined:
      return offer.reason === 'relay_mint_failed' ? NO_ROUTE_GUIDANCE : offer.guidance
    case 'relay_signed_out':
      return NO_ROUTE_GUIDANCE
    case 'relay_not_entitled':
      return 'Orca Relay isn’t included with the Orca account this server is signed in to.'
    default:
      return 'Orca Relay could not create a pairing invite for this server. Try again.'
  }
}

export function listPairedDesktopMobileDevices(
  devices: readonly DeviceEntry[],
  callerDeviceId: string
): PairedDesktopListMobileResult {
  const byId = new Map(devices.map((device) => [device.deviceId, device]))
  const supersededAnchorIds = buildSupersededMobileAnchorIds(devices)
  return {
    devices: devices
      .filter((device) =>
        isPairedDesktopOwnedMobile(device, callerDeviceId, byId, supersededAnchorIds)
      )
      .sort((a, b) => b.pairedAt - a.pairedAt)
      .map(({ deviceId, name, pairedAt, lastSeenAt }) => ({
        deviceId,
        name,
        pairedAt,
        lastSeenAt: lastSeenAt > 0 ? lastSeenAt : null
      }))
  }
}

export function revokePairedDesktopMobileDevice(
  devices: readonly DeviceEntry[],
  callerDeviceId: string,
  deviceId: string,
  revoke: (device: DeviceEntry) => boolean
): PairedDesktopRevokeMobileResult {
  const byId = new Map(devices.map((device) => [device.deviceId, device]))
  const candidate = byId.get(deviceId)
  if (
    !candidate ||
    !isPairedDesktopOwnedMobile(
      candidate,
      callerDeviceId,
      byId,
      buildSupersededMobileAnchorIds(devices)
    )
  ) {
    return { status: 'not_found' }
  }
  return { status: revoke(candidate) ? 'revoked' : 'cleanup_failed' }
}

function buildSupersededMobileAnchorIds(devices: readonly DeviceEntry[]): ReadonlySet<string> {
  const superseded = new Set<string>()
  for (const candidate of devices) {
    if (
      candidate.scope === 'mobile' &&
      candidate.credentialKind === 'device-key' &&
      candidate.ephemeral !== true &&
      candidate.forkedFrom !== undefined
    ) {
      superseded.add(candidate.forkedFrom)
    }
  }
  return superseded
}

function isPairedDesktopOwnedMobile(
  device: DeviceEntry,
  callerDeviceId: string,
  byId: ReadonlyMap<string, DeviceEntry>,
  supersededAnchorIds: ReadonlySet<string>
): boolean {
  if (!isPairedMobileDevice(device)) {
    return false
  }
  const owned =
    device.createdByDeviceId === callerDeviceId ||
    (device.forkedFrom !== undefined &&
      byId.get(device.forkedFrom)?.createdByDeviceId === callerDeviceId)
  if (!owned) {
    return false
  }
  return !(device.credentialKind === undefined && supersededAnchorIds.has(device.deviceId))
}
