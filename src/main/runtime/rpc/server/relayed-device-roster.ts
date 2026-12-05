import {
  DELEGATED_PHONE_NAME_MAX_CHARS,
  type DelegatedPhone
} from '../../../../shared/remote-runtime/pairing/delegated-mobile-device-contract'
import type { DeviceEntry } from './pairing/device-entry'
import type { DeviceRegistry } from './pairing/device-registry'

/** This desktop's own paired phones, as every relayed server is told of them. Null when the
 *  registry is missing or unreadable: an empty list would revoke every phone. */
export function relayedPhoneRoster(
  registry: DeviceRegistry | null,
  computerName: string
): DelegatedPhone[] | null {
  if (!registry?.isReadable()) {
    return null
  }
  return registry
    .listDevices()
    .filter(
      // Phones delegated by another desktop remain that desktop's relay responsibility.
      // Keep still-authorized bearer anchors until their bearer is actually retired on keyed sign-in.
      (device) =>
        device.scope === 'mobile' &&
        device.lastSeenAt > 0 &&
        device.parentDeviceId === undefined &&
        device.bearerRetired !== true
    )
    .map((device) => ({
      phoneKey: device.deviceId,
      name: `${device.name} via ${computerName}`.slice(0, DELEGATED_PHONE_NAME_MAX_CHARS)
    }))
}

type RelayedRuntimeClient = { deviceId: string; browser: boolean }

/** Paired desktop/web clients this desktop relayed to each of its WSL hosts, this launch only.
 *  Memory-only on purpose: after a restart the next sync drops their children on the host. */
export class RelayedRuntimeClients {
  // By server, then by sync key: a browser session of a device is its own, browser-marked child.
  private readonly byEnvironment = new Map<string, Map<string, RelayedRuntimeClient>>()

  /** Returns the sync key: `browser` comes from the socket's proven caller scope, never a claim. */
  add(environmentId: string, deviceId: string, browser: boolean): string {
    const phoneKey = browser ? `browser:${deviceId}` : deviceId
    const clients = this.byEnvironment.get(environmentId) ?? new Map<string, RelayedRuntimeClient>()
    clients.set(phoneKey, { deviceId, browser })
    this.byEnvironment.set(environmentId, clients)
    return phoneKey
  }

  /** The runtime children a sync to `environmentId` asks for. A client revoked here is no longer
   *  in `devices`, so the next sync drops its child on the host. */
  listFor(
    environmentId: string,
    devices: readonly DeviceEntry[],
    computerName: string
  ): DelegatedPhone[] {
    const clients = this.byEnvironment.get(environmentId)
    if (!clients || clients.size === 0) {
      return []
    }
    // Only this desktop's own top-level runtime pairings; never a phone or a delegated row.
    const paired = new Map(
      devices
        .filter((device) => device.scope === 'runtime' && device.parentDeviceId === undefined)
        .map((device) => [device.deviceId, device])
    )
    return [...clients].flatMap(([phoneKey, client]) => {
      const device = paired.get(client.deviceId)
      return device
        ? [
            {
              phoneKey,
              name: `${device.name} via ${computerName}`.slice(0, DELEGATED_PHONE_NAME_MAX_CHARS),
              scope: 'runtime' as const,
              ...(client.browser ? { browser: true as const } : {})
            }
          ]
        : []
    })
  }
}
