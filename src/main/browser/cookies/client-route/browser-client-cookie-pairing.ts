import { pairingEnvironmentId } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { resolveEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { getRuntimeEnvironmentRegistryRoot } from '../../../ipc/runtime-environments/catalog/runtime-environment-registry-root'
import { pairedBrowserRouteIdentity } from '../../client-hosts/lifecycle/paired-runtime-browser-route-identity'
import { getPairedRuntimeBrowserClientRouteIdentity } from '../../client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import { activeBrowserRoutePartitionOrcaProfileId } from '../../routing/partitions/browser-route-partition-binding-runtime'
import {
  clientHostCookieTargetKey,
  readCookieTargetEpoch
} from '../refresh/browser-cookie-import-record'

/** A valid pairing can have no desktop host. Only then may an import fall back to the server. */
export async function verifyClientCookiePairing(
  environmentId: string,
  pairingRevision: number | undefined
) {
  const orcaProfileId = activeBrowserRoutePartitionOrcaProfileId()
  if (!orcaProfileId || !Number.isSafeInteger(pairingRevision)) {
    return null
  }
  const pairedId = pairingEnvironmentId(environmentId)
  const hostKey = clientHostCookieTargetKey(pairedId)
  const epoch = readCookieTargetEpoch(hostKey)
  const isCurrent = () =>
    activeBrowserRoutePartitionOrcaProfileId() === orcaProfileId &&
    readCookieTargetEpoch(hostKey) === epoch
  const environment = await resolveEnvironment(getRuntimeEnvironmentRegistryRoot(), pairedId).catch(
    () => null
  )
  if (
    environment?.id !== pairedId ||
    (environment.pairingRevision ?? environment.createdAt) !== pairingRevision ||
    !isCurrent()
  ) {
    return null
  }

  const { routeIdentity: saved } = pairedBrowserRouteIdentity(
    orcaProfileId,
    environment,
    environment.runtimeId ?? 'offline'
  )
  const live = getPairedRuntimeBrowserClientRouteIdentity(pairedId)
  if (
    live &&
    (live.pairingRevision !== pairingRevision ||
      live.pairingAuthorityConnectionIdentity !== saved.pairingAuthorityConnectionIdentity ||
      live.authorityConnectionIdentity !== saved.authorityConnectionIdentity)
  ) {
    return null
  }
  // Relayed WSL pages live on the paired machine.
  const relayed = pairedId !== environmentId
  return {
    isCurrent,
    saved,
    live: relayed ? null : live,
    relayed,
    hasRuntimeId: !!environment.runtimeId
  }
}
