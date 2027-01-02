import { randomUUID } from 'node:crypto'
import type { MobilePairingConnectionMode } from '#shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import { PAIRING_OFFER_VERSION } from '#shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { encodePairingOffer } from '#shared/remote-runtime/pairing/pairing'
import type { RuntimePairingReach } from '#shared/remote-runtime/pairing/runtime-pairing-reach'
import {
  mobileRelayMintFailureFromUnknown,
  type MobileRelayMintFailure
} from '#shared/remote-runtime/relay/mobile-relay-mint-failure'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import type { RelayDeviceBinding } from '../../../mobile-cloud-relay/pairing/relay-revoke-outbox'
import type { DeviceRegistry } from './device-registry'
import { isExpiredPairingOffer, type AccountPhone } from './device-entry'
import { hasPendingMobileOfferRequiringRotation } from './pairing-offer-expiry'
import type { PairingOfferPrerequisites } from './pairing-offer-prerequisites'
import {
  DEVICE_REGISTRY_UNAVAILABLE_GUIDANCE,
  pairingUnavailable,
  type MobilePairingOffer,
  type MobileRelayPairingProvider,
  type PairingOfferUnavailable
} from '../runtime-rpc-pairing-types'

// How long an automatic mint waits for an on-demand Relay install before reporting it missing.
const RELAY_PROVIDER_INSTALL_WAIT_MS = 15_000

export type AutomaticMobilePairingArgs = {
  address?: string | null
  name?: string
  rotate?: boolean
  rotateFromDeviceId?: string
  offerTtlMs?: number
  createdByDeviceId?: string
  reach: RuntimePairingReach
  /** For the phone that asked with this sign-in: a new offer that leaves every other one as it is. */
  accountPhone?: AccountPhone
}

export type AutomaticMobilePairingHost = {
  validatePrerequisites: (args: {
    address?: string | null
    createdByDeviceId?: string
  }) => PairingOfferPrerequisites
  getRelayProvider: () => MobileRelayPairingProvider | null
  installRelayProvider: (() => Promise<unknown>) | null
  isGenerationCurrent: (generation: number) => boolean
  getDeviceRegistry: () => DeviceRegistry | null
  getE2EEPublicKey: () => string | null
  createDirectOffer: (args: {
    address?: string | null
    name?: string
    rotate?: boolean
    offerTtlMs?: number
    createdByDeviceId?: string
    reach?: RuntimePairingReach
    deviceId?: string
    accountPhone?: AccountPhone
  }) =>
    | PairingOfferUnavailable
    | {
        available: true
        pairingUrl: string
        endpoint: string
        deviceId: string
        webClientUrl: string | null
        offerExpiresAt: number | null
      }
  storeConnectionMode: (deviceId: string, mode: MobilePairingConnectionMode) => boolean
  setRelayDeviceBinding: (deviceId: string, binding: RelayDeviceBinding) => Promise<boolean>
  queuePendingRelayRevokes: (createdByDeviceId?: string) => boolean
  queueRelayDeviceRevoke: (binding: RelayDeviceBinding) => boolean
  queueOrRetainRelayDeviceRevoke: (deviceId: string, binding: RelayDeviceBinding) => void
  discardPendingDevice: (deviceId: string) => void
  superseded: () => PairingOfferUnavailable
}

function relayMintFailed(relayFailure: MobileRelayMintFailure): PairingOfferUnavailable {
  return {
    available: false,
    reason: 'relay_mint_failed',
    guidance:
      'Orca Relay could not create a pairing invite. Use LAN (Tailscale or same Wi‑Fi) or retry Relay.',
    relayFailure
  }
}

function revokeUnpairedRelayInvite(
  host: AutomaticMobilePairingHost,
  deviceId: string,
  binding: RelayDeviceBinding
): void {
  // Never revoke a deviceId that already authenticated a phone during the async Relay mint.
  if ((host.getDeviceRegistry()?.getDevice(deviceId)?.lastSeenAt ?? 0) > 0) {
    return
  }
  host.queueRelayDeviceRevoke(binding)
}

type PendingOffer = ReturnType<DeviceRegistry['getPendingDevice']>

/** The unscanned code that could be shown again, and whether a new one must replace it and the others. */
function findPendingOffer(
  registry: DeviceRegistry,
  args: AutomaticMobilePairingArgs
): { pending: PendingOffer; needsRotation: boolean } {
  const pending = args.accountPhone
    ? null
    : registry.getPendingDevice('mobile', args.offerTtlMs, [], args.createdByDeviceId)
  const switchingPendingPolicy =
    !args.accountPhone &&
    hasPendingMobileOfferRequiringRotation(
      registry.listPendingDevices('mobile', args.createdByDeviceId),
      {
        connectionMode: 'automatic',
        hasReusablePending: pending != null,
        reach: args.reach,
        createdByDeviceId: args.createdByDeviceId
      }
    )
  // Unbound legacy automatic rows cannot be re-shown.
  const needsRotation = Boolean(
    args.rotate ||
    switchingPendingPolicy ||
    (pending != null &&
      (pending.deviceId === args.rotateFromDeviceId || pending.relayBinding === undefined))
  )
  return { pending, needsRotation }
}

/** Whether the code to show again is still that code: unscanned, in date, same token, same connection mode. */
function isStillUnscannedOffer(
  registry: DeviceRegistry | null,
  deviceId: string,
  token: string
): boolean {
  const device = registry?.getDevice(deviceId)
  return (
    device != null &&
    device.lastSeenAt === 0 &&
    !isExpiredPairingOffer(device, Date.now()) &&
    registry?.matchesDeviceToken(deviceId, token) === true &&
    registry?.getMobilePairingConnectionMode(deviceId) === 'automatic'
  )
}

/** Takes back an offer whose Relay part failed late. A phone that has signed in meanwhile keeps its Relay access. */
function withdrawRelayOffer(
  host: AutomaticMobilePairingHost,
  deviceId: string,
  binding: RelayDeviceBinding,
  reusedPending: boolean
): void {
  if ((host.getDeviceRegistry()?.getDevice(deviceId)?.lastSeenAt ?? 0) === 0) {
    host.queueOrRetainRelayDeviceRevoke(deviceId, binding)
  }
  if (!reusedPending) {
    host.discardPendingDevice(deviceId)
  }
}

type DirectOffer = {
  available: true
  endpoint: string
  offerExpiresAt: number | null
  webClientUrl: string | null
}

/** Re-checks the creator without re-minting, so crossing the reuse margin keeps the offer. */
function showPendingOfferAgain(
  host: AutomaticMobilePairingHost,
  args: AutomaticMobilePairingArgs,
  {
    deviceId,
    pending,
    binding
  }: { deviceId: string; pending: NonNullable<PendingOffer>; binding: RelayDeviceBinding }
): PairingOfferUnavailable | DirectOffer {
  const offerExpiresAt = pending.offerExpiresAt ?? null
  const prerequisites = host.validatePrerequisites(args)
  if (!prerequisites.available) {
    revokeUnpairedRelayInvite(host, deviceId, binding)
    return prerequisites
  }
  return { available: true, endpoint: prerequisites.endpoint, offerExpiresAt, webClientUrl: null }
}

/** Saves a new offer under the id its Relay invite was made for; any failure takes the invite back. */
function createNewOffer(
  host: AutomaticMobilePairingHost,
  args: AutomaticMobilePairingArgs,
  {
    deviceId,
    pending,
    needsRotation,
    binding
  }: {
    deviceId: string
    pending: PendingOffer
    needsRotation: boolean
    binding: RelayDeviceBinding
  }
): PairingOfferUnavailable | DirectOffer {
  if (needsRotation && !host.queuePendingRelayRevokes(args.createdByDeviceId)) {
    host.queueRelayDeviceRevoke(binding)
    return pairingUnavailable(
      'device_registry_unavailable',
      'Could not persist Relay cleanup before rotating the pairing code.'
    )
  }
  const direct = host.createDirectOffer({ ...args, rotate: needsRotation, deviceId })
  if (!direct.available) {
    host.queueRelayDeviceRevoke(binding)
    return direct
  }
  if (direct.deviceId !== deviceId) {
    if (pending?.deviceId !== direct.deviceId) {
      host.discardPendingDevice(direct.deviceId)
    }
    host.queueRelayDeviceRevoke(binding)
    return host.superseded()
  }
  const { endpoint, offerExpiresAt, webClientUrl } = direct
  if (!host.storeConnectionMode(deviceId, 'automatic')) {
    host.queueOrRetainRelayDeviceRevoke(deviceId, binding)
    host.discardPendingDevice(deviceId)
    return pairingUnavailable('device_registry_unavailable', DEVICE_REGISTRY_UNAVAILABLE_GUIDANCE)
  }
  return { available: true, endpoint, offerExpiresAt, webClientUrl }
}

export async function mintAutomaticMobilePairingOffer(
  host: AutomaticMobilePairingHost,
  args: AutomaticMobilePairingArgs,
  generation: number
): Promise<MobilePairingOffer> {
  const prerequisites = host.validatePrerequisites(args)
  if (!prerequisites.available) {
    return prerequisites
  }
  const { pending, needsRotation } = findPendingOffer(prerequisites.deviceRegistry, args)
  const reusingPending = !needsRotation && pending != null
  const candidateDeviceId = reusingPending ? pending.deviceId : randomUUID()
  const pendingToken = reusingPending ? pending.token : null

  if (!host.getRelayProvider() && host.installRelayProvider) {
    // Bounded: the install waits for the persisted proxy, which has no time limit of its own.
    await withTimeout(host.installRelayProvider(), RELAY_PROVIDER_INSTALL_WAIT_MS, undefined)
  }
  const relayProvider = host.getRelayProvider()
  if (!relayProvider) {
    return relayMintFailed({
      code: 'relay_provider_unavailable',
      stage: 'provider_missing',
      message: 'Orca Relay is not available on this host'
    })
  }
  // Mint the Relay invite before writing to orca-devices.json so failed/aborted mints leave no pending rows.
  let relayPairing: Awaited<ReturnType<MobileRelayPairingProvider['createPairingRelay']>>
  try {
    relayPairing = await relayProvider.createPairingRelay(candidateDeviceId)
  } catch (error) {
    // Provider errors may contain credentials/metadata; log validated codes only.
    const relayFailure = mobileRelayMintFailureFromUnknown({
      stage: 'create_pairing_relay',
      error,
      fallbackCode: 'relay_mint_failed',
      fallbackMessage: 'Relay pairing invite request failed'
    })
    console.warn(`[runtime] Failed to create Relay pairing invite: ${relayFailure.code}`)
    return relayMintFailed(relayFailure)
  }
  const currentRegistry = host.getDeviceRegistry()
  const pendingStillReusable =
    pendingToken === null || isStillUnscannedOffer(currentRegistry, candidateDeviceId, pendingToken)
  if (
    !host.isGenerationCurrent(generation) ||
    relayProvider !== host.getRelayProvider() ||
    !pendingStillReusable
  ) {
    revokeUnpairedRelayInvite(host, candidateDeviceId, relayPairing.binding)
    return host.superseded()
  }

  const minted = { deviceId: candidateDeviceId, binding: relayPairing.binding }
  const offer = reusingPending
    ? showPendingOfferAgain(host, args, { ...minted, pending })
    : createNewOffer(host, args, { ...minted, pending, needsRotation })
  if (!offer.available) {
    return offer
  }

  let bound = false
  try {
    bound = await host.setRelayDeviceBinding(candidateDeviceId, relayPairing.binding)
  } catch (error) {
    console.warn('[runtime] Failed to persist Relay pairing binding:', error)
  }
  if (!bound) {
    withdrawRelayOffer(host, candidateDeviceId, relayPairing.binding, reusingPending)
    return relayMintFailed({
      code: 'relay_binding_failed',
      stage: 'binding_failed',
      message: 'Could not store Relay binding for the pairing device'
    })
  }
  const deviceToken = host.getDeviceRegistry()?.getSessionToken(candidateDeviceId)
  const publicKeyB64 = host.getE2EEPublicKey()
  if (!deviceToken || !publicKeyB64) {
    withdrawRelayOffer(host, candidateDeviceId, relayPairing.binding, reusingPending)
    return relayMintFailed({
      code: 'e2ee_key_unavailable',
      stage: 'e2ee_missing',
      message: 'E2EE public key unavailable for Relay pairing'
    })
  }
  return {
    available: true,
    deviceId: candidateDeviceId,
    endpoint: offer.endpoint,
    webClientUrl: offer.webClientUrl,
    offerExpiresAt: offer.offerExpiresAt,
    connectionMode: 'automatic',
    pairingUrl: encodePairingOffer(
      {
        v: PAIRING_OFFER_VERSION,
        endpoint: offer.endpoint,
        deviceToken,
        publicKeyB64,
        pairedDeviceId: candidateDeviceId,
        scope: 'mobile',
        relay: relayPairing.relay
      },
      relayPairing.now
    )
  }
}
