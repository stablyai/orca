import { createListenerSet } from '../../../src/shared/collections/listener-set'
import { mutateStoredHosts } from './host-list-mutation-queue'
import type { HostProfile, StoredHostProfile } from './host-profile'

// Disconnect holds across launches until Connect or the computer's own screen; lists and retries never redial these.
const userDisconnectedByHost = new Map<string, boolean>()
const revisionListeners = createListenerSet()
let revision = 0

export const subscribeHostUserDisconnectRevision = revisionListeners.subscribe
export const getHostUserDisconnectRevision = (): number => revision

export const isHostUserDisconnected = (hostId: string): boolean =>
  userDisconnectedByHost.get(hostId) === true

export function applyHostUserDisconnectChoices(hosts: HostProfile[]): HostProfile[] {
  let updatedHosts: HostProfile[] | undefined
  for (const [index, host] of hosts.entries()) {
    const disconnected = userDisconnectedByHost.get(host.id)
    if (disconnected !== undefined && disconnected !== (host.userDisconnected === true)) {
      updatedHosts ??= hosts.slice()
      updatedHosts[index] = { ...host, userDisconnected: disconnected || undefined }
    }
  }
  return updatedHosts ?? hosts
}

/** The first read counts: a later one may predate the write of this session's own choice. */
export function seedUserDisconnectedHosts(hosts: readonly StoredHostProfile[]): void {
  for (const { id, userDisconnected } of hosts) {
    if (!userDisconnectedByHost.has(id)) {
      userDisconnectedByHost.set(id, userDisconnected === true)
    }
  }
}

export function setHostUserDisconnected(hostId: string, disconnected: boolean): void {
  const previous = userDisconnectedByHost.get(hostId)
  if (previous === disconnected) {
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
  if ((previous === true) !== disconnected) {
    revision += 1
    revisionListeners.notify()
  }
}

/** Not a Connect: telling lists before they drop the removed computer would close another's connection. */
export function forgetHostUserDisconnect(hostId: string): void {
  userDisconnectedByHost.set(hostId, false)
}
