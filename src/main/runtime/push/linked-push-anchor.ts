import type { MobilePushRegisterInput } from '../../../shared/notifications/mobile-push-contract'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import type { DeviceEntry } from '../rpc/server/pairing/device-entry'
import type { DeviceRegistry } from '../rpc/server/pairing/device-registry'
import { mobilePushTokenDigest } from './push-token-digest'
import type { PushUnregisterOutbox } from './push-unregister-outbox'

export type LinkedPushAnchorMode = 'same-token' | 'opt-out'
export type PushRegisterStorageFailure = 'not_mobile' | 'registration_storage_failed'

/** Stores a gateway-accepted push registration or returns the refusal reason. */
export function storeDevicePushRegistration(
  registry: Pick<DeviceRegistry, 'setPushRegistration'>,
  input: MobilePushRegisterInput,
  registrationId: string
): PushRegisterStorageFailure | null {
  try {
    const stored = registry.setPushRegistration(input.deviceId, {
      registrationId,
      filter: input.filter,
      expiresAt: Date.now() + 7 * 24 * 60 * 60_000,
      tokenDigest: mobilePushTokenDigest(input)
    })
    // False means the device was removed or left mobile scope while the gateway call was in flight.
    return stored ? null : 'not_mobile'
  } catch (error) {
    console.warn('[push] Failed to persist a push registration:', error)
    return 'registration_storage_failed'
  }
}

/** Persists a gateway delete before clearing the local push registration, then triggers flush. */
export function unregisterDevicePushRegistration(args: {
  registry: Pick<DeviceRegistry, 'getDevice' | 'setPushRegistration'>
  outbox: Pick<PushUnregisterOutbox, 'enqueue'>
  deviceId: string
  onFlush: () => void
}): { unregistered: boolean; tokenDigest: string | undefined } {
  const registration = args.registry.getDevice(args.deviceId)?.pushRegistration
  if (!registration) {
    return { unregistered: false, tokenDigest: undefined }
  }
  args.outbox.enqueue({ registrationId: registration.registrationId, deviceId: args.deviceId })
  try {
    args.registry.setPushRegistration(args.deviceId, null)
  } finally {
    args.onFlush()
  }
  return { unregistered: true, tokenDigest: registration.tokenDigest }
}

/**
 * Finds a forked mobile device's bearer anchor whose push registration should be cleaned up:
 * - `same-token`: on fork re-registration, only when the anchor holds the same push token digest.
 * - `opt-out`: on fork unregister, when digests match, or when either digest is absent and no
 *   other persistent mobile fork without its own push registration shares that anchor.
 */
export function findLinkedPushAnchorId(
  devices: readonly DeviceEntry[],
  deviceId: string,
  forkTokenDigest: string | undefined,
  mode: LinkedPushAnchorMode
): string | null {
  const device = devices.find((candidate) => candidate.deviceId === deviceId)
  if (device?.scope !== 'mobile' || device.forkedFrom === undefined || device.ephemeral === true) {
    return null
  }
  const anchor = devices.find((candidate) => candidate.deviceId === device.forkedFrom)
  const anchorReg = anchor?.pushRegistration
  if (!anchor || anchor.scope !== 'mobile' || !anchorReg) {
    return null
  }
  if (mode === 'same-token') {
    return forkTokenDigest !== undefined && anchorReg.tokenDigest === forkTokenDigest
      ? anchor.deviceId
      : null
  }
  if (forkTokenDigest !== undefined && anchorReg.tokenDigest !== undefined) {
    return anchorReg.tokenDigest === forkTokenDigest ? anchor.deviceId : null
  }
  // Once a fork has registered its own distinct token, repeated opt-outs must not clear the anchor.
  if (forkTokenDigest === undefined && device.hasRegisteredOwnPush === true) {
    return null
  }
  const sharedWithUnregisteredSibling = devices.some(
    (candidate) =>
      candidate.deviceId !== deviceId &&
      candidate.scope === 'mobile' &&
      candidate.credentialKind === 'device-key' &&
      candidate.ephemeral !== true &&
      candidate.forkedFrom === anchor.deviceId &&
      candidate.pushRegistration === undefined
  )
  return sharedWithUnregisteredSibling ? null : anchor.deviceId
}

/** Runs serialized cleanup on a migrated fork's bearer anchor when a matching registration remains. */
export async function unregisterLinkedPushAnchor(args: {
  deviceOperations: Map<string, Promise<void>>
  registry: Pick<DeviceRegistry, 'listDevices' | 'getDevice' | 'setPushRegistration'>
  outbox: Pick<PushUnregisterOutbox, 'enqueue'>
  deviceId: string
  forkTokenDigest: string | undefined
  mode: LinkedPushAnchorMode
  onFlush: () => void
}): Promise<boolean> {
  const anchorId = findLinkedPushAnchorId(
    args.registry.listDevices(),
    args.deviceId,
    args.forkTokenDigest,
    args.mode
  )
  if (!anchorId) {
    return false
  }
  const result = await runKeyedSerializedOperation(args.deviceOperations, anchorId, async () =>
    findLinkedPushAnchorId(
      args.registry.listDevices(),
      args.deviceId,
      args.forkTokenDigest,
      args.mode
    ) === anchorId
      ? unregisterDevicePushRegistration({
          registry: args.registry,
          outbox: args.outbox,
          deviceId: anchorId,
          onFlush: args.onFlush
        })
      : { unregistered: false }
  )
  return result.unregistered
}
