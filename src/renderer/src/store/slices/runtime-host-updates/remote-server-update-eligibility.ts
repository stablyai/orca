import { hasReachedAppVersion } from '../../../../../shared/app-lifecycle/identity/app-version'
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
  if (!entry || entry.support?.automatic === false) {
    return false
  }
  if (entry.phase === 'failed' && entry.failedTargetVersion !== undefined) {
    return offersNewerBuild(entry)
  }
  return entry.phase === 'available' || entry.phase === 'failed'
}

/**
 * Whether the action re-attempts the failed target ("Retry"). A kept diagnostic whose fresh offer
 * is another build installs that offer instead, so its action reads "Update".
 */
export function isRemoteServerUpdateRetry(entry: RemoteServerUpdateEntry): boolean {
  return (
    entry.phase === 'failed' &&
    (entry.failedTargetVersion === undefined || entry.failedTargetVersion === entry.targetVersion)
  )
}

/**
 * A kept failure diagnostic is information only: Retry shows only when the fresh offer beside it
 * would install a newer build, never just to clear the diagnostic on a host already current.
 */
function offersNewerBuild(entry: RemoteServerUpdateEntry): boolean {
  const { currentVersion, targetVersion } = entry
  if (!targetVersion) {
    return false
  }
  if (!currentVersion) {
    return true
  }
  return currentVersion !== targetVersion && !hasReachedAppVersion(currentVersion, targetVersion)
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
