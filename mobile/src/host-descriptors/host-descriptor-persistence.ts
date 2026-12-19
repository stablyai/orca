import { mutateStoredHosts } from '../host-catalog/host-list-mutation-queue'
import {
  withReportedDescriptor,
  type ReportedHostDescriptor
} from '../host-catalog/host-name-identity'

// Keep authenticated descriptor upkeep best-effort; older hosts omitting both fields must not churn stored rows.
export async function updateHostDescriptor(
  hostId: string,
  descriptor: ReportedHostDescriptor
): Promise<void> {
  if (
    descriptor.machineName === null &&
    descriptor.platform === null &&
    (descriptor.machine ?? null) === null &&
    (descriptor.installationId ?? null) === null
  ) {
    return
  }
  try {
    await mutateStoredHosts((hosts) => {
      const index = hosts.findIndex((host) => host.id === hostId)
      const updated = index === -1 ? null : withReportedDescriptor(hosts[index]!, descriptor)
      if (updated === null || updated === hosts[index]) {
        return hosts
      }
      const next = hosts.slice()
      next[index] = updated
      return next
    })
  } catch {
    // Unreadable storage is the next read's problem, not this bookkeeping's.
  }
}

/** Drop persisted store identity after revocation so a relaunch never re-seeds a refused pairing. */
export async function clearPersistedHostInstallation(hostId: string): Promise<void> {
  try {
    await mutateStoredHosts((hosts) => {
      const index = hosts.findIndex((host) => host.id === hostId)
      const current = index === -1 ? null : hosts[index]!
      if (!current || current.lastKnownInstallationId === undefined) {
        return hosts
      }
      const { lastKnownInstallationId: _cleared, ...rest } = current
      const next = hosts.slice()
      next[index] = rest
      return next
    })
  } catch {
    // Best-effort cleanup; revocation already fences in-memory state.
  }
}
