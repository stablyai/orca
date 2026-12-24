import type { MobilePushRegisterInput } from '../../../shared/notifications/mobile-push-contract'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import type { DeviceEntry } from '../rpc/server/pairing/device-entry'
import type { DeviceRegistry } from '../rpc/server/pairing/device-registry'
import { mobilePushTokenDigest } from './push-token-digest'
import type { PushUnregisterOutbox } from './push-unregister-outbox'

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

/** A token row can be shared by several phones; a keyed row belongs to one, even after its token rolls. */
function heldByAnotherPhone(
  device: DeviceEntry | undefined,
  tokenDigest: string | undefined
): boolean {
  const heldDigest = device?.pushRegistration?.tokenDigest
  return (
    device?.credentialKind !== 'device-key' &&
    tokenDigest !== undefined &&
    heldDigest !== undefined &&
    heldDigest !== tokenDigest
  )
}

/** Persists a gateway delete before clearing the local push registration, then triggers flush. */
export function unregisterDevicePushRegistration(args: {
  registry: Pick<DeviceRegistry, 'getDevice' | 'setPushRegistration'>
  outbox: Pick<PushUnregisterOutbox, 'enqueue'>
  deviceId: string
  /** The phone opting out; older phones do not send it. */
  tokenDigest: string | undefined
  onFlush: () => void
}): { unregistered: boolean; tokenDigest: string | undefined } {
  const device = args.registry.getDevice(args.deviceId) ?? undefined
  const registration = device?.pushRegistration
  if (!registration || heldByAnotherPhone(device, args.tokenDigest)) {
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

/** The pairing row a migrated phone left behind, only while it still holds one of that phone's tokens. */
export function findLinkedPushAnchorId(
  devices: readonly DeviceEntry[],
  deviceId: string,
  phoneTokenDigests: readonly (string | undefined)[]
): string | null {
  const device = devices.find((candidate) => candidate.deviceId === deviceId)
  if (device?.scope !== 'mobile' || device.forkedFrom === undefined || device.ephemeral === true) {
    return null
  }
  const anchor = devices.find((candidate) => candidate.deviceId === device.forkedFrom)
  const anchorDigest = anchor?.pushRegistration?.tokenDigest
  // Without a match the registration may be another phone's, so it is left to its lease.
  return anchor?.scope === 'mobile' &&
    anchorDigest !== undefined &&
    phoneTokenDigests.includes(anchorDigest)
    ? anchor.deviceId
    : null
}

/** Runs serialized cleanup on a migrated fork's bearer anchor when a matching registration remains. */
export async function unregisterLinkedPushAnchor(args: {
  deviceOperations: Map<string, Promise<void>>
  registry: Pick<DeviceRegistry, 'listDevices' | 'getDevice' | 'setPushRegistration'>
  outbox: Pick<PushUnregisterOutbox, 'enqueue'>
  deviceId: string
  phoneTokenDigests: readonly (string | undefined)[]
  onFlush: () => void
}): Promise<boolean> {
  const findAnchorId = () =>
    findLinkedPushAnchorId(args.registry.listDevices(), args.deviceId, args.phoneTokenDigests)
  const anchorId = findAnchorId()
  if (!anchorId) {
    return false
  }
  const result = await runKeyedSerializedOperation(args.deviceOperations, anchorId, async () =>
    findAnchorId() === anchorId
      ? unregisterDevicePushRegistration({
          registry: args.registry,
          outbox: args.outbox,
          deviceId: anchorId,
          tokenDigest: undefined,
          onFlush: args.onFlush
        })
      : { unregistered: false }
  )
  return result.unregistered
}
