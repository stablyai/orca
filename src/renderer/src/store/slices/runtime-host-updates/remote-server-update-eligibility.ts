import type { RemoteServerUpdateEntry } from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'

type Statuses = ReadonlyMap<string, RuntimeEnvironmentStatus>

/** Revoked, replaced or retired: the pairing is gone, so Update/Retry can't reach this server. Lost
 * contact proves neither and keeps them (docs/reference/ssh-execution-boundary.md). */
export function isRemoteServerUpdateWithdrawn(
  status: RuntimeEnvironmentStatus | undefined
): boolean {
  const snapshot = status?.snapshot
  if (!snapshot) {
    return false
  }
  return (
    snapshot.retired === true ||
    (snapshot.verification === 'blocked' &&
      (snapshot.blockedReason === 'access-revoked' || snapshot.blockedReason === 'server-replaced'))
  )
}

export function hasRemoteServerUpdateActionPhase(
  entry: RemoteServerUpdateEntry | undefined
): boolean {
  return entry?.phase === 'available' || entry?.phase === 'failed'
}

/** Whether Update/Retry may start for this entry; every surface and Start share this rule. */
export function isRemoteServerUpdateActionable(
  entry: RemoteServerUpdateEntry | undefined,
  status: RuntimeEnvironmentStatus | undefined
): boolean {
  return hasRemoteServerUpdateActionPhase(entry) && !isRemoteServerUpdateWithdrawn(status)
}

let lastEntries: ReadonlyMap<string, RemoteServerUpdateEntry> | null = null
let lastStatuses: Statuses | null = null
let lastKey = ''

/** Withdrawn entry IDs as one string, so a selector compares by value; recomputed only when either map changes. */
export function withdrawnRemoteServerUpdateKey(
  entries: ReadonlyMap<string, RemoteServerUpdateEntry>,
  statuses: Statuses
): string {
  if (entries === lastEntries && statuses === lastStatuses) {
    return lastKey
  }
  let key = ''
  for (const environmentId of entries.keys()) {
    if (isRemoteServerUpdateWithdrawn(statuses.get(environmentId))) {
      key += `${environmentId}\n`
    }
  }
  lastEntries = entries
  lastStatuses = statuses
  lastKey = key
  return key
}
