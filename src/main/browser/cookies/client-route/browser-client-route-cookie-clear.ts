import { app } from 'electron'
import { skipPendingWslMoveBrowserCookieCopies } from '../../../persistence/moving-wsl-projects/desktop-state/wsl-move-browser-cookie-copy'
import { boundRoutePartition } from './browser-client-route-cookie-import'
import { forgetClientRouteCookieImportSource } from './client-route-cookie-import-source-store'
import { getPairedRuntimeBrowserClientRouteIdentity } from '../../client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import {
  bumpCookieTargetEpoch,
  clientCookieTargetKey
} from '../refresh/browser-cookie-import-record'
import { clearRoutePartitionCookies } from '../route-partition/browser-route-partition-cookie-clear'

/** Clears the jar a server profile's This-device pages use on this desktop; null when this desktop doesn't host them. */
export async function clearClientRouteProfileCookies(
  environmentId: string,
  profileId: string
): Promise<boolean | null> {
  const routeIdentity = getPairedRuntimeBrowserClientRouteIdentity(environmentId)
  if (!routeIdentity) {
    return null
  }
  bumpCookieTargetEpoch(clientCookieTargetKey(environmentId, profileId))
  skipPendingWslMoveBrowserCookieCopies(app.getPath('userData'), environmentId, profileId)
  const partition = boundRoutePartition(routeIdentity, profileId)
  const clearBadge = () => forgetClientRouteCookieImportSource({ route: environmentId, profileId })
  await (partition !== null
    ? clearRoutePartitionCookies(partition, { afterWipe: clearBadge })
    : clearBadge())
  return true
}
