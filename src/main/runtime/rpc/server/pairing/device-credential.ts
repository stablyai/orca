import { randomBytes, randomUUID } from 'node:crypto'
import type { DeviceScope } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimePairingReach } from '../../../../../shared/remote-runtime/pairing/runtime-pairing-reach'
import type { PendingOfferOptions, TokenDeviceEntry } from './device-entry'
import { validGrants } from './device-registry-row-validation'
import type { RuntimeDeviceGrant } from '../../callers/rpc-method-permission'
import { hashPairingToken } from './device-token-hash'

export function mintDeviceCredential(): { deviceId: string; token: string } {
  return { deviceId: randomUUID(), token: randomBytes(24).toString('hex') }
}

/** A never-seen token row; it authenticates only once the registry persists it. */
export function mintTokenDevice(
  name: string,
  scope: DeviceScope,
  pairingReach: RuntimePairingReach,
  grants: readonly RuntimeDeviceGrant[],
  { offerTtlMs, createdByDeviceId, deviceId, accountPhone }: PendingOfferOptions = {}
): TokenDeviceEntry {
  const validatedGrants = validGrants(grants, scope)
  const pairedAt = Date.now()
  const credential = mintDeviceCredential()
  return {
    ...credential,
    ...(deviceId ? { deviceId } : {}),
    tokenHash: hashPairingToken(credential.token),
    name,
    scope,
    pairedAt,
    lastSeenAt: 0,
    recordsExposure: true,
    // Every new offer can be exchanged for a client-held credential; legacy clients ignore this.
    ticket: true,
    pairingReach,
    ...(validatedGrants ? { grants: validatedGrants } : {}),
    ...(offerTtlMs !== undefined ? { offerExpiresAt: pairedAt + offerTtlMs } : {}),
    ...(createdByDeviceId ? { createdByDeviceId } : {}),
    ...(accountPhone ? { accountPhone } : {})
  }
}
