// Shared push registration selection and dead-token retirement for alert and badge delivery.
import type {
  MobilePushRegistration,
  MobilePushRegisterInput
} from '../../../shared/notifications/mobile-push-contract'
import type { PushBurstSlot } from './push-burst-slots'
import { mobilePushTokenDigest } from './push-token-digest'

export type PushDispatcherRegistry = {
  listDevices(): readonly { deviceId: string; pushRegistration?: MobilePushRegistration }[]
  setPushRegistration(deviceId: string, registration: MobilePushRegistration | null): boolean
}

export type PushTarget = {
  deviceId: string
  registration: MobilePushRegistration
  /** The burst slot this push holds, so another host can learn whether it went out. */
  slot?: PushBurstSlot
}

/** One target per phone token: re-pairing a phone leaves a row per pairing, and each would push. */
export function livePushTargets(
  devices: ReturnType<PushDispatcherRegistry['listDevices']>,
  now: number
): PushTarget[] {
  const targets: PushTarget[] = []
  const indexByDigest = new Map<string, number>()
  for (const { deviceId, pushRegistration: registration } of devices) {
    if (!registration || registration.expiresAt <= now) {
      continue
    }
    const digest = registration.tokenDigest
    const index = digest === undefined ? undefined : indexByDigest.get(digest)
    if (index === undefined) {
      if (digest !== undefined) {
        indexByDigest.set(digest, targets.length)
      }
      targets.push({ deviceId, registration })
    } else if (registration.expiresAt > targets[index].registration.expiresAt) {
      // The newest registration carries the phone's current filter.
      targets[index] = { deviceId, registration }
    }
  }
  return targets
}

/** Forgets registrations the gateway reports dead, unless the device re-registered since. */
export function dropDeadPushRegistrations(
  registry: PushDispatcherRegistry,
  targets: readonly { deviceId: string; registration: MobilePushRegistration }[],
  results: readonly { registrationId: string; status: string }[]
): boolean {
  let dropped = false
  for (const result of results) {
    if (result.status !== 'dead') {
      continue
    }
    const target = targets.find(
      (entry) => entry.registration.registrationId === result.registrationId
    )
    if (
      !target ||
      registry.listDevices().find((device) => device.deviceId === target.deviceId)
        ?.pushRegistration !== target.registration
    ) {
      continue
    }
    try {
      if (registry.setPushRegistration(target.deviceId, null)) {
        dropped = true
      }
    } catch (error) {
      console.warn('[push] Failed to drop a dead push registration:', error)
    }
  }
  return dropped
}

export function isLiveClearedIosBadgeRenewal(
  registrationId: string,
  input: MobilePushRegisterInput,
  previous: MobilePushRegistration | undefined,
  now: number
): boolean {
  return (
    input.platform === 'ios' &&
    input.filter.clearBadgeOnOpen === true &&
    previous?.registrationId === registrationId &&
    previous.filter.badge === true &&
    previous.filter.clearBadgeOnOpen === true &&
    previous.expiresAt > now &&
    previous.tokenDigest === mobilePushTokenDigest(input)
  )
}

export function maxLiveBadgeExpiry(
  devices: readonly { pushRegistration?: MobilePushRegistration }[],
  now: number
): number {
  let max = 0
  for (const { pushRegistration: reg } of devices) {
    if (reg?.filter.badge === true && reg.expiresAt > now && reg.expiresAt > max) {
      max = reg.expiresAt
    }
  }
  return max
}
