import {
  DELEGATED_PHONE_NAME_MAX_CHARS,
  type DelegatedPhone
} from '../../../shared/remote-runtime/pairing/delegated-mobile-device-contract'
import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import type { DeviceEntry } from '../rpc/server/pairing/device-entry'

type RelayedRuntimeClient = { deviceId: string; browser: boolean; connections: Set<string> }

/** Paired desktop/web clients this desktop relays to each of its WSL hosts, while connected.
 *  Memory-only on purpose: after a restart the first sync to the host drops their children. */
export class RelayedRuntimeClients {
  // By server, then by sync key: a browser session of a device is its own, browser-marked child.
  private readonly byEnvironment = new Map<string, Map<string, RelayedRuntimeClient>>()

  /** Returns the sync key: `browser` comes from the socket's proven caller scope, never a claim. */
  add(environmentId: string, deviceId: string, browser: boolean, connectionId: string): string {
    const phoneKey = browser ? `browser:${deviceId}` : deviceId
    const clients = this.byEnvironment.get(environmentId) ?? new Map<string, RelayedRuntimeClient>()
    const client = clients.get(phoneKey) ?? { deviceId, browser, connections: new Set<string>() }
    client.connections.add(connectionId)
    clients.set(phoneKey, client)
    this.byEnvironment.set(environmentId, clients)
    return phoneKey
  }

  /** True when a client's last connection closed: the next sync must drop its child on the host. */
  dropConnection(connectionId: string): boolean {
    let dropped = false
    for (const clients of this.byEnvironment.values()) {
      for (const [phoneKey, client] of clients) {
        if (client.connections.delete(connectionId) && client.connections.size === 0) {
          clients.delete(phoneKey)
          dropped = true
        }
      }
    }
    return dropped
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
              name: sliceAtCodeUnitLimit(
                `${device.name} via ${computerName}`,
                DELEGATED_PHONE_NAME_MAX_CHARS
              ),
              scope: 'runtime' as const,
              ...(client.browser ? { browser: true as const } : {})
            }
          ]
        : []
    })
  }
}
