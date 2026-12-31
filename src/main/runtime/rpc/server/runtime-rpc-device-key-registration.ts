import type {
  RegisterDeviceKeyParams,
  RegisterDeviceKeyResult
} from '../../../../shared/remote-runtime/pairing/device-key-registration-contract'
import { verifyEd25519Detached } from '#shared/remote-runtime/e2ee/node/ed25519-crypto'
import {
  sanitizeDeviceLabel,
  verifyDeviceProof
} from '../../../../shared/remote-runtime/pairing/device-key-proof'
import type { DeviceRegistry } from './pairing/device-registry'
import type { AuthenticatedMobileSocket } from '../mobile/mobile-socket-wiring'

/** Fork the installation's token row; possession proof binds to this socket's v2 transcript and cannot be replayed elsewhere. */
export function registerSocketDeviceKey(
  registry: DeviceRegistry,
  socket: AuthenticatedMobileSocket,
  params: RegisterDeviceKeyParams,
  onMobileRegistered?: () => void
): RegisterDeviceKeyResult {
  if (!socket.transcriptHashB64) {
    throw new Error('device_key_requires_e2ee_v2')
  }
  if (
    !verifyDeviceProof({
      devicePublicKeyB64: params.devicePublicKeyB64,
      deviceProofB64: params.deviceProofB64,
      purpose: 'register',
      transcriptHashB64: socket.transcriptHashB64,
      verifySignature: verifyEd25519Detached
    })
  ) {
    throw new Error('bad_proof')
  }
  const legacy = registry.resolveAuthenticatedPrincipal(socket.device)
  if (!legacy) {
    throw new Error('unauthorized')
  }
  const refresh =
    legacy.scope === 'mobile' &&
    legacy.credentialKind === 'device-key' &&
    legacy.parentDeviceId === undefined &&
    legacy.ephemeral !== true
  if (refresh && legacy.devicePublicKeyB64 !== params.devicePublicKeyB64) {
    throw new Error('bad_proof')
  }
  const entry = refresh
    ? legacy
    : registry.forkDeviceKey(
        legacy.deviceId,
        params.devicePublicKeyB64,
        sanitizeDeviceLabel(params.deviceLabel, legacy.name),
        { ephemeral: params.ephemeral === true }
      )
  if (legacy.scope === 'mobile') {
    registry.refreshMobileDeviceLabel(entry.deviceId, params.deviceLabel)
    if (!refresh) {
      onMobileRegistered?.()
    }
  }
  return { deviceId: entry.deviceId, credentialRevision: entry.credentialRevision ?? 0 }
}
