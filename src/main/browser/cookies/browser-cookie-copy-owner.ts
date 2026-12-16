import {
  currentBrowserRoutePartitionBindingStore,
  activeBrowserRoutePartitionOrcaProfileId
} from '../routing/partitions/browser-route-partition-binding-runtime'
import { browserRouteBindingRevision } from '../routing/partitions/browser-route-partition-binding-store'
import {
  isCookiePartitionClearing,
  readCookieImportPartitionGeneration
} from './refresh/browser-cookie-import-record'
import { isCookieSessionRetired } from './mutation/cookie-mutation-lock'
import { isBrowserRoutePartitionRetiring } from '../routing/partitions/browser-route-partition-retirement-gate'
import { session, type Session } from 'electron'
import { isBrowserRoutePartition } from '../routing/partitions/browser-route-identity'
import { browserSessionRegistry } from '../sessions/profiles/browser-session-registry'
import { isBrowserCookieShuttingDown } from './session-restore/browser-cookie-shutdown-signal'

export type CookieCopyGenerations = { source: number; destination: number }

export function captureCookieCopyOwner(
  partition: string,
  generation: number
): {
  owner: Session
  isCurrent: () => boolean
} {
  const isRoute = isBrowserRoutePartition(partition)
  const profileId = browserSessionRegistry.profileIdForPartition(partition)
  const orcaProfileId = activeBrowserRoutePartitionOrcaProfileId()
  if (isRoute && isBrowserRoutePartitionRetiring(partition)) {
    throw new Error('browser_partition_cookie_copy_unavailable')
  }
  const binding = isRoute ? currentBrowserRoutePartitionBindingStore().get(partition) : null
  let revision = browserRouteBindingRevision()
  if (isRoute ? !binding : profileId === null) {
    throw new Error('browser_partition_cookie_copy_unavailable')
  }
  const owner = session.fromPartition(partition)
  const isCurrent = (): boolean => {
    if (
      isBrowserCookieShuttingDown() ||
      isCookiePartitionClearing(partition) ||
      readCookieImportPartitionGeneration(partition) !== generation ||
      session.fromPartition(partition) !== owner ||
      isCookieSessionRetired(owner)
    ) {
      return false
    }
    if (!isRoute) {
      return browserSessionRegistry.profileIdForPartition(partition) === profileId
    }
    if (
      isBrowserRoutePartitionRetiring(partition) ||
      activeBrowserRoutePartitionOrcaProfileId() !== orcaProfileId
    ) {
      return false
    }
    if (revision !== browserRouteBindingRevision()) {
      if (currentBrowserRoutePartitionBindingStore().get(partition) !== binding) {
        return false
      }
      revision = browserRouteBindingRevision()
    }
    return true
  }
  return { owner, isCurrent }
}
