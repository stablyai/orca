import type { DeviceRegistry } from './device-registry'
import { resolveAdvertisedPairingEndpoint } from './network/pairing-endpoint'
import { listensForClients } from '../own-desktop-access'
import {
  DEVICE_REGISTRY_UNAVAILABLE_GUIDANCE,
  E2EE_KEY_UNAVAILABLE_GUIDANCE,
  pairingUnavailable,
  remoteAccessDisabledOffer,
  type PairingOfferUnavailable
} from '../runtime-rpc-pairing-types'

export type PairingOfferPrerequisitesHost = {
  pairingInitializationFailure: PairingOfferUnavailable | null
  webSocketEndpoint: string | null
  deviceRegistry: DeviceRegistry | null
  e2eePublicKey: string | null
}

export type PairingOfferPrerequisites =
  | PairingOfferUnavailable
  | {
      available: true
      endpoint: string
      publicKeyB64: string
      deviceRegistry: DeviceRegistry
    }

export function validatePairingOfferPrerequisites(
  host: PairingOfferPrerequisitesHost,
  args: { address?: string | null; createdByDeviceId?: string; scope?: 'mobile' | 'runtime' }
): PairingOfferPrerequisites {
  // The offer a WSL host publishes at startup; every requested one is refused before it gets here.
  const ownDesktop = args.scope === 'runtime' && !args.createdByDeviceId
  const disabled = ownDesktop && listensForClients() ? null : remoteAccessDisabledOffer()
  if (disabled) {
    return disabled
  }
  if (host.pairingInitializationFailure) {
    return host.pairingInitializationFailure
  }
  if (!host.webSocketEndpoint) {
    return pairingUnavailable(
      'websocket_unavailable',
      'WebSocket pairing is unavailable. Inspect preceding runtime errors and choose an unused --port if the listener failed.'
    )
  }
  if (!host.deviceRegistry) {
    return pairingUnavailable('device_registry_unavailable', DEVICE_REGISTRY_UNAVAILABLE_GUIDANCE)
  }
  if (!host.e2eePublicKey) {
    return pairingUnavailable('e2ee_key_unavailable', E2EE_KEY_UNAVAILABLE_GUIDANCE)
  }
  const advertised = resolveAdvertisedPairingEndpoint(host.webSocketEndpoint, args.address)
  if (!advertised.ok) {
    return pairingUnavailable(advertised.reason, advertised.guidance)
  }
  // Network and Relay preparation can yield. Check the creator at the synchronous mint boundary.
  if (
    args.createdByDeviceId &&
    !host.deviceRegistry
      .listDevices({ fresh: true })
      .some((device) => device.deviceId === args.createdByDeviceId)
  ) {
    return pairingUnavailable('revoked', 'The device that requested this pairing was revoked.')
  }
  return {
    available: true,
    endpoint: advertised.endpoint,
    publicKeyB64: host.e2eePublicKey,
    deviceRegistry: host.deviceRegistry
  }
}
