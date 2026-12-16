import { verifyClientCookiePairing } from './browser-client-cookie-pairing'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { ClientHostRouteIdentity } from '../../client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import { currentBrowserRoutePartitionBindingStore } from '../../routing/partitions/browser-route-partition-binding-runtime'
import { isBrowserRoutePartitionRetiring } from '../../routing/partitions/browser-route-partition-retirement-gate'
import { app } from 'electron'
import { skipPendingWslMoveBrowserCookieCopies } from '../../../persistence/moving-wsl-projects/desktop-state/wsl-move-browser-cookie-copy'
import { boundRoutePartition } from './browser-client-route-cookie-bindings'
import { forgetClientRouteCookieImportSource } from './client-route-cookie-import-source-store'
import {
  bumpCookieTargetEpoch,
  clientCookieTargetKey
} from '../refresh/browser-cookie-import-record'
import { clearRoutePartitionCookies } from '../route-partition/browser-route-partition-cookie-clear'

export async function clearClientRouteProfileCookies(
  environmentId: string,
  profileId: string,
  pairingRevision: number
): Promise<boolean | 'not-applicable'> {
  const pairing = await verifyClientCookiePairing(environmentId, pairingRevision)
  if (!pairing?.isCurrent()) {
    return false
  }
  if (pairing.relayed) {
    return 'not-applicable'
  }
  const { live, saved } = pairing
  // An unknown runtime id cannot identify a legacy per-process jar.
  if (
    !live &&
    !pairing.hasRuntimeId &&
    !boundRoutePartition(saved, profileId) &&
    [...currentBrowserRoutePartitionBindingStore().listBindings().values()].some(
      (binding) => binding.storageScope === saved.storageScope || binding.storageScope === null
    )
  ) {
    return false
  }
  return clearVerifiedClientProfile(environmentId, profileId, live ?? saved)
}

/** Recovery has already verified the failure and host epoch. Reserve without yielding. */
export async function clearVerifiedClientProfile(
  environmentId: string,
  profileId: string,
  routeIdentity: ClientHostRouteIdentity
): Promise<boolean | 'not-applicable'> {
  const partition = boundRoutePartition(routeIdentity, profileId)
  if (partition && isBrowserRoutePartitionRetiring(partition)) {
    return false
  }
  bumpCookieTargetEpoch(clientCookieTargetKey(environmentId, profileId))
  skipPendingWslMoveBrowserCookieCopies(app.getPath('userData'), environmentId, profileId)
  await clearRoutePartitionCookies(partition, {
    hostId: toRuntimeExecutionHostId(environmentId),
    afterWipe: () => forgetClientRouteCookieImportSource({ route: environmentId, profileId })
  })
  return partition === null ? 'not-applicable' : true
}
