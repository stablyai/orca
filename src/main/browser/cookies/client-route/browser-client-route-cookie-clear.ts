import { pairingEnvironmentId } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { resolveEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { getRuntimeEnvironmentRegistryRoot } from '../../../ipc/runtime-environments/catalog/runtime-environment-registry-root'
import { pairedBrowserRouteIdentity } from '../../client-hosts/lifecycle/paired-runtime-browser-route-identity'
import type { ClientHostRouteIdentity } from '../../client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import {
  activeBrowserRoutePartitionOrcaProfileId,
  currentBrowserRoutePartitionBindingStore
} from '../../routing/partitions/browser-route-partition-binding-runtime'
import { isBrowserRoutePartitionRetiring } from '../../routing/partitions/browser-route-partition-retirement-gate'
import { app } from 'electron'
import { skipPendingWslMoveBrowserCookieCopies } from '../../../persistence/moving-wsl-projects/desktop-state/wsl-move-browser-cookie-copy'
import { boundRoutePartition } from './browser-client-route-cookie-bindings'
import { forgetClientRouteCookieImportSource } from './client-route-cookie-import-source-store'
import { getPairedRuntimeBrowserClientRouteIdentity } from '../../client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import {
  bumpCookieTargetEpoch,
  clientCookieTargetKey,
  clientHostCookieTargetKey,
  readCookieTargetEpoch
} from '../refresh/browser-cookie-import-record'
import { clearRoutePartitionCookies } from '../route-partition/browser-route-partition-cookie-clear'

export async function clearClientRouteProfileCookies(
  environmentId: string,
  profileId: string,
  pairingRevision: number
): Promise<boolean> {
  const hostKey = clientHostCookieTargetKey(environmentId)
  const epoch = readCookieTargetEpoch(hostKey)
  const orcaProfileId = activeBrowserRoutePartitionOrcaProfileId()
  const pairedId = pairingEnvironmentId(environmentId)
  const environment = await resolveEnvironment(getRuntimeEnvironmentRegistryRoot(), pairedId)
  if (
    !orcaProfileId ||
    environment.id !== pairedId ||
    (environment.pairingRevision ?? environment.createdAt) !== pairingRevision ||
    readCookieTargetEpoch(hostKey) !== epoch
  ) {
    return false
  }
  // A relayed WSL host's client pages live on the paired machine.
  if (pairedId !== environmentId) {
    return true
  }
  const { routeIdentity: saved } = pairedBrowserRouteIdentity(
    orcaProfileId,
    environment,
    environment.runtimeId ?? 'offline'
  )
  const live = getPairedRuntimeBrowserClientRouteIdentity(environmentId)
  if (
    live &&
    (live.pairingAuthorityConnectionIdentity !== saved.pairingAuthorityConnectionIdentity ||
      live.authorityConnectionIdentity !== saved.authorityConnectionIdentity)
  ) {
    return false
  }
  // An unknown runtime id cannot identify a legacy per-process jar.
  if (
    !live &&
    !environment.runtimeId &&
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
): Promise<boolean> {
  const partition = boundRoutePartition(routeIdentity, profileId)
  if (partition && isBrowserRoutePartitionRetiring(partition)) {
    return false
  }
  bumpCookieTargetEpoch(clientCookieTargetKey(environmentId, profileId))
  skipPendingWslMoveBrowserCookieCopies(app.getPath('userData'), environmentId, profileId)
  const clearBadge = () => forgetClientRouteCookieImportSource({ route: environmentId, profileId })
  await (partition !== null
    ? clearRoutePartitionCookies(partition, { afterWipe: clearBadge })
    : clearBadge())
  return true
}
