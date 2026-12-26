import { mutateStoredHosts } from './host-list-mutation-queue'
import type { StoredHostProfile } from './host-profile'

// Disconnect holds across launches until Connect or the computer's own screen; lists and retries never redial these.
const userDisconnectedByHost = new Map<string, boolean>()

export const isHostUserDisconnected = (hostId: string): boolean =>
  userDisconnectedByHost.get(hostId) === true

/** Only a read-only process following a different writer can replace a session's own choice. */
export function seedUserDisconnectedHosts(
  hosts: readonly StoredHostProfile[],
  source: 'initial' | 'external' = 'initial'
): void {
  for (const { id, userDisconnected } of hosts) {
    if (source === 'external' || !userDisconnectedByHost.has(id)) {
      userDisconnectedByHost.set(id, userDisconnected === true)
    }
  }
}

export function setHostUserDisconnected(hostId: string, disconnected: boolean): void {
  if (userDisconnectedByHost.get(hostId) === disconnected) {
    return
  }
  userDisconnectedByHost.set(hostId, disconnected)
  void mutateStoredHosts((hosts) => {
    const index = hosts.findIndex((host) => host.id === hostId)
    if (index === -1 || (hosts[index]!.userDisconnected === true) === disconnected) {
      return hosts
    }
    const next = hosts.slice()
    next[index] = { ...next[index]!, userDisconnected: disconnected || undefined }
    return next
  }).catch(() => {
    // The choice still holds for this session.
  })
}
