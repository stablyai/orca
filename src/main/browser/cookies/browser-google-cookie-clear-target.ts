import { whenBrowserRoutePartitionsReady } from '../routing/partitions/browser-route-partition-retirement-gate'
import type {
  BrowserCookieImportResult,
  BrowserSessionProfile
} from '#shared/browser/workspaces/browser-workspace-types'
import type { GoogleCookieClearLocalTarget } from '#shared/browser/cookies/browser-google-cookie-clear'
import { bindRoutePartition } from './client-route/browser-client-route-cookie-import'
import { browserSessionRegistry } from '../sessions/profiles/browser-session-registry'
import {
  getPairedRuntimeBrowserClientRouteIdentity,
  nextTabClientRouteIdentity
} from '../client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import { restoreBrowserRoutePartitionSessionCookies } from './session-restore/browser-session-cookie-route-restore'
import {
  routeSnapshotPath,
  snapshotPath
} from './session-restore/browser-session-cookie-snapshot-file'

export async function googleCookieClearLocalTarget(
  profileId: string,
  environmentId: string | null
): Promise<GoogleCookieClearLocalTarget | null> {
  if (environmentId) {
    await whenBrowserRoutePartitionsReady()
    if (!(await nextTabClientRouteIdentity(environmentId))) {
      return null
    }
  }
  return currentLocalTarget(profileId, environmentId)
}

function currentLocalTarget(
  profileId: string,
  environmentId: string | null
): GoogleCookieClearLocalTarget | null {
  const identity = environmentId ? getPairedRuntimeBrowserClientRouteIdentity(environmentId) : null
  if (environmentId && !identity) {
    return null
  }
  const profile = browserSessionRegistry.getProfile(profileId)
  if (!profile) {
    throw new Error('Browser profile not found')
  }
  return {
    profileId,
    environmentId,
    partition: identity ? bindRoutePartition(identity, profileId) : profile.partition,
    routeIdentity: identity ? JSON.stringify(identity) : null
  }
}

export async function clearGoogleCookiesForLocalTarget(target: GoogleCookieClearLocalTarget) {
  if (target.environmentId) {
    await whenBrowserRoutePartitionsReady()
  }
  const current = currentLocalTarget(target.profileId, target.environmentId)
  if (
    !current ||
    current.partition !== target.partition ||
    current.routeIdentity !== target.routeIdentity
  ) {
    throw new Error('The browser profile connection changed. Try again.')
  }
  const route = target.environmentId
    ? getPairedRuntimeBrowserClientRouteIdentity(target.environmentId)
    : null
  const partition = browserSessionRegistry.getProfile(target.profileId)?.partition
  if (target.environmentId) {
    // A route jar restores its saved session cookies lazily; a later restore would undo this clear.
    await restoreBrowserRoutePartitionSessionCookies(target.partition)
  }
  const { clearGoogleCookiesFromPartition } = await import('./browser-google-cookie-clear')
  return clearGoogleCookiesFromPartition(
    target.partition,
    () => {
      if (
        browserSessionRegistry.getProfile(target.profileId)?.partition !== partition ||
        (target.environmentId &&
          getPairedRuntimeBrowserClientRouteIdentity(target.environmentId) !== route)
      ) {
        throw new Error('The browser profile connection changed. Try again.')
      }
    },
    target.environmentId ? routeSnapshotPath(target.partition) : snapshotPath(target.profileId)
  )
}

export function retainLocalGoogleCookieClearTarget(
  result: Extract<BrowserCookieImportResult, { ok: true }>,
  profile: BrowserSessionProfile,
  profileId: string
): BrowserCookieImportResult {
  return {
    ...result,
    profileId,
    googleCookieClearTarget: {
      label: profile.label,
      local: {
        profileId: profile.id,
        environmentId: null,
        partition: profile.partition,
        routeIdentity: null
      }
    }
  }
}
