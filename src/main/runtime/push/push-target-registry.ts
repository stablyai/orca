// Push registration selection and dead-token retirement.
import type { MobilePushRegistration } from '../../../shared/notifications/mobile-push-contract'

export type PushDispatcherRegistry = {
  listDevices(): readonly { deviceId: string; pushRegistration?: MobilePushRegistration }[]
  setPushRegistration(deviceId: string, registration: MobilePushRegistration | null): boolean
}

export type PushTarget = {
  deviceId: string
  registration: MobilePushRegistration
  /** The burst slots this push holds, so another host can learn whether it went out. */
  slots?: string[]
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
): void {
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
      registry.setPushRegistration(target.deviceId, null)
    } catch (error) {
      console.warn('[push] Failed to drop a dead push registration:', error)
    }
  }
}
