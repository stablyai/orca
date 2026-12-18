import { randomUUID } from 'node:crypto'
import type { MobilePairingConnectionMode } from '../../../../../shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import { PAIRING_OFFER_VERSION } from '../../../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { encodePairingOffer } from '../../../../../shared/remote-runtime/pairing/pairing'
import type { RuntimePairingReach } from '../../../../../shared/remote-runtime/pairing/runtime-pairing-reach'
import {
  mobileRelayMintFailureFromUnknown,
  type MobileRelayMintFailure
} from '../../../../../shared/remote-runtime/relay/mobile-relay-mint-failure'
import { withTimeout } from '../../../../../shared/concurrency/promise-timeout-fallback'
import type { RelayDeviceBinding } from '../../../mobile-cloud-relay/pairing/relay-revoke-outbox'
import type { DeviceRegistry } from './device-registry'
import { sameRelayFamily } from './relay-binding-family'
import { isExpiredPairingOffer } from './device-entry'
import { hasPendingMobileOfferRequiringRotation } from './pairing-offer-expiry'
import type { PairingOfferPrerequisites } from './pairing-offer-prerequisites'
import {
  DEVICE_REGISTRY_UNAVAILABLE_GUIDANCE,
  pairingUnavailable,
  type DirectPairingOffer,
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
  offerTtlMs?: number
  createdByDeviceId?: string
  reach: RuntimePairingReach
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
  createDirectOffer: (args: AutomaticMobilePairingArgs & { deviceId: string }) => DirectPairingOffer
  storeConnectionMode: (deviceId: string, mode: MobilePairingConnectionMode) => boolean
  setRelayDeviceBinding: (deviceId: string, binding: RelayDeviceBinding) => Promise<boolean>
  queuePendingRelayRevokes: (createdByDeviceId?: string) => boolean
  queueRelayDeviceRevoke: (binding: RelayDeviceBinding) => Promise<boolean>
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

async function retireRelayInvite(
  host: AutomaticMobilePairingHost,
  registry: DeviceRegistry,
  deviceId: string,
  binding: RelayDeviceBinding,
  reusingPending: boolean
): Promise<void> {
  // A refresh shares its ID with the previous QR. Only the unused invite should expire.
  if (reusingPending || binding.relayDeviceId !== deviceId) {
    return
  }
  // Stop detaches the registry. Either session or another writer may have seen this phone.
  const current = host.getDeviceRegistry() ?? registry
  if (registry.getDevice(deviceId)?.lastSeenAt || current.getDevice(deviceId)?.lastSeenAt) {
    return
  }
  const device = current.listDevices({ fresh: true }).find((row) => row.deviceId === deviceId)
  if (device && (device.scope !== 'mobile' || device.lastSeenAt !== 0)) {
    return
  }
  if (device) {
    try {
      if (!current.removePendingMobileDevice(deviceId)) {
        return
      }
    } catch (error) {
      console.error('[runtime] Failed to drop an unused mobile pairing credential:', error)
      return
    }
  }
  await host.queueRelayDeviceRevoke(binding)
}

export async function mintAutomaticMobilePairingOffer(
  host: AutomaticMobilePairingHost,
  args: AutomaticMobilePairingArgs,
  generation: number,
  replacing?: RelayDeviceBinding
): Promise<MobilePairingOffer> {
  const prerequisites = host.validatePrerequisites(args)
  if (!prerequisites.available) {
    return prerequisites
  }
  const registry = prerequisites.deviceRegistry
  const pending = registry.getPendingDevice('mobile', args.offerTtlMs, [], args.createdByDeviceId)
  const switchingPendingPolicy = hasPendingMobileOfferRequiringRotation(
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
    args.rotate || switchingPendingPolicy || (pending != null && pending.relayBinding === undefined)
  )
  const reusingPending = !needsRotation && pending != null
  const candidateDeviceId = reusingPending ? pending.deviceId : randomUUID()

  if (!host.getRelayProvider() && host.installRelayProvider) {
    // Bounded: the install waits for the persisted proxy, which has no time limit of its own.
    await withTimeout(host.installRelayProvider(), RELAY_PROVIDER_INSTALL_WAIT_MS, undefined)
  }
  if (!host.isGenerationCurrent(generation) || registry !== host.getDeviceRegistry()) {
    return host.superseded()
  }
  const relayProvider = host.getRelayProvider()
  if (!relayProvider) {
    return relayMintFailed({
      code: 'relay_provider_unavailable',
      stage: 'provider_missing',
      message: 'Orca Relay is not available on this host'
    })
  }
  const isCurrent = () =>
    host.isGenerationCurrent(generation) &&
    registry === host.getDeviceRegistry() &&
    relayProvider === host.getRelayProvider()
  // Mint the Relay invite before writing to orca-devices.json so failed/aborted mints leave no pending rows.
  let relayPairing: Awaited<ReturnType<MobileRelayPairingProvider['createPairingRelay']>>
  try {
    relayPairing = await relayProvider.createPairingRelay(candidateDeviceId)
  } catch (error) {
    if (!isCurrent()) {
      return host.superseded()
    }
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
  const retire = () =>
    retireRelayInvite(host, registry, candidateDeviceId, relayPairing.binding, reusingPending)
  if (
    !isCurrent() ||
    relayPairing.binding.relayDeviceId !== candidateDeviceId ||
    (replacing && !sameRelayFamily(replacing, relayPairing.binding))
  ) {
    await retire()
    return host.superseded()
  }

  let directEndpoint = prerequisites.endpoint
  let offerExpiresAt: number | null = pending?.offerExpiresAt ?? null
  let webClientUrl: string | null = null
  if (reusingPending) {
    const device = registry
      .listDevices({ fresh: true })
      .find((row) => row.deviceId === candidateDeviceId)
    if (
      !device ||
      device.lastSeenAt !== 0 ||
      isExpiredPairingOffer(device, Date.now()) ||
      !registry.matchesDeviceToken(candidateDeviceId, pending.token) ||
      registry.getMobilePairingConnectionMode(candidateDeviceId) !== 'automatic'
    ) {
      return host.superseded()
    }
    // Re-check creator synchronously without re-minting so crossing the reuse margin keeps the offer.
    const postMintPrerequisites = host.validatePrerequisites(args)
    if (!postMintPrerequisites.available) {
      return postMintPrerequisites
    }
    // The first invite revealed a different owner. Never publish it on the old family's ID.
    if (device.relayBinding && !sameRelayFamily(device.relayBinding, relayPairing.binding)) {
      return mintAutomaticMobilePairingOffer(
        host,
        { ...args, rotate: true },
        generation,
        relayPairing.binding
      )
    }
    directEndpoint = postMintPrerequisites.endpoint
  } else {
    if (needsRotation && !host.queuePendingRelayRevokes(args.createdByDeviceId)) {
      await retire()
      return pairingUnavailable(
        'device_registry_unavailable',
        'Could not persist Relay cleanup before rotating the pairing code.'
      )
    }
    if (!isCurrent()) {
      await retire()
      return host.superseded()
    }
    const direct = host.createDirectOffer({
      ...args,
      rotate: needsRotation,
      deviceId: candidateDeviceId
    })
    if (!direct.available) {
      await retire()
      return direct
    }
    if (direct.deviceId !== candidateDeviceId) {
      await retire()
      return host.superseded()
    }
    directEndpoint = direct.endpoint
    offerExpiresAt = direct.offerExpiresAt
    webClientUrl = direct.webClientUrl
    if (!host.storeConnectionMode(candidateDeviceId, 'automatic')) {
      await retire()
      return pairingUnavailable('device_registry_unavailable', DEVICE_REGISTRY_UNAVAILABLE_GUIDANCE)
    }
  }

  let bound = false
  try {
    bound = await host.setRelayDeviceBinding(candidateDeviceId, relayPairing.binding)
  } catch (error) {
    console.warn('[runtime] Failed to persist Relay pairing binding:', error)
  }
  const published = registry
    .listDevices({ fresh: true })
    .find((row) => row.deviceId === candidateDeviceId)
  if (
    !isCurrent() ||
    !published ||
    published.lastSeenAt !== 0 ||
    isExpiredPairingOffer(published, Date.now())
  ) {
    await retire()
    return host.superseded()
  }
  if (!bound) {
    await retire()
    return relayMintFailed({
      code: 'relay_binding_failed',
      stage: 'binding_failed',
      message: 'Could not store Relay binding for the pairing device'
    })
  }
  const deviceToken = registry.getSessionToken(candidateDeviceId)
  const publicKeyB64 = host.getE2EEPublicKey()
  if (!deviceToken || !publicKeyB64) {
    await retire()
    return relayMintFailed({
      code: 'e2ee_key_unavailable',
      stage: 'e2ee_missing',
      message: 'E2EE public key unavailable for Relay pairing'
    })
  }
  return {
    available: true,
    deviceId: candidateDeviceId,
    endpoint: args.reach === 'relay' && !args.address ? null : directEndpoint,
    webClientUrl,
    offerExpiresAt,
    connectionMode: 'automatic',
    pairingUrl: encodePairingOffer({
      v: PAIRING_OFFER_VERSION,
      endpoint: directEndpoint,
      deviceToken,
      publicKeyB64,
      pairedDeviceId: candidateDeviceId,
      scope: 'mobile',
      relay: relayPairing.relay
    })
  }
}
