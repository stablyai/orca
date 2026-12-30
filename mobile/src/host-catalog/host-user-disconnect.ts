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

export function applyHostUserDisconnects(hosts: HostProfile[]): HostProfile[] {
  let updatedHosts: HostProfile[] | undefined
  for (const [index, host] of hosts.entries()) {
    if (isHostUserDisconnected(host.id) && !host.userDisconnected) {
      updatedHosts ??= hosts.slice()
      updatedHosts[index] = { ...host, userDisconnected: true }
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
  // A Connect must not notify: shrinking Home's auto-connect set would close another live computer.
  if (disconnected) {
    revision += 1
    revisionListeners.notify()
  }
}
