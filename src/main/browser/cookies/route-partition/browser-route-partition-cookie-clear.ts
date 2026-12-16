import { dismissRouteCookieNotices } from '../client-route/browser-route-cookie-notices'
import { retainCookieCopyPartition } from '../../routing/partitions/browser-route-partition-retention'
import { session } from 'electron'
import {
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { waitForBrowserRoutePartitionRetirement } from '../../routing/partitions/browser-route-partition-retirement-gate'
import { routeSnapshotPath } from '../session-restore/browser-session-cookie-snapshot-file'
import { boundLocalSshBrowserPartition } from '../../routing/local-host-partitions/local-ssh-browser-partition-bindings'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import {
  beginCookiePartitionClear,
  bumpCookieTargetEpoch,
  deleteCookieImportRecord,
  sshCookieTargetKey
} from '../refresh/browser-cookie-import-record'
import {
  forgetClientRouteCookieImportSource,
  sshCookieImportRoute
} from '../client-route/client-route-cookie-import-source-store'

/** Clears a route jar (SSH or This-device pages) durably; keeps Refresh/badge metadata if the wipe fails. */
export async function clearRoutePartitionCookies(
  partition: string | null,
  { hostId, afterWipe }: { hostId: ExecutionHostId; afterWipe?: () => Promise<void> }
): Promise<void> {
  await (partition === null ? afterWipe?.() : wipeRoutePartition(partition, afterWipe))
  browserSessionRegistry.onProfilesChanged?.(hostId)
}

async function wipeRoutePartition(
  partition: string,
  afterWipe?: () => Promise<void>
): Promise<void> {
  // Reserve the clear and bump generation immediately so concurrent imports/restores cannot land mid-wipe.
  const releasePin = retainCookieCopyPartition(partition)
  const releaseClear = beginCookiePartitionClear(partition)
  try {
    await waitForBrowserRoutePartitionRetirement(partition)
    const { clearBrowserCookieJar } =
      await import('../session-restore/browser-session-cookie-clear')
    await clearBrowserCookieJar(session.fromPartition(partition), routeSnapshotPath(partition))
    await deleteCookieImportRecord(partition)
    await afterWipe?.()
    dismissRouteCookieNotices(partition)
    void import('../sign-in-import/browser-sign-in-import-memory')
      .then(({ forgetSignInImportPartition }) => forgetSignInImportPartition(partition, false))
      .catch(() => {})
  } finally {
    releaseClear()
    releasePin()
  }
}

/** Clears the jar this SSH host's pages of one local profile use, on this computer. */
export async function clearSshRouteProfileCookies(
  targetId: string,
  profileId: string
): Promise<boolean> {
  if (!browserSessionRegistry.getProfile(profileId)) {
    return false
  }
  // Advance the logical target epoch synchronously so an unbound picker/discovery cannot bind afterward.
  bumpCookieTargetEpoch(sshCookieTargetKey(targetId, profileId))
  // Read before the badge goes, so a binding conflict fails with the badge still telling the truth.
  const partition = boundLocalSshBrowserPartition(targetId, profileId)
  await clearRoutePartitionCookies(partition, {
    hostId: toSshExecutionHostId(targetId),
    afterWipe: () =>
      forgetClientRouteCookieImportSource({ route: sshCookieImportRoute(targetId), profileId })
  })
  return true
}
