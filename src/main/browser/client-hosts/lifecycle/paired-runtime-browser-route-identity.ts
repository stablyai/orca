import {
  browserAuthorityExecutionHostStorageIdentity,
  legacyBrowserNativeExecutionHostStorageIdentity
} from '../../routing/identity/browser-execution-host-storage-identity'
import { deriveBrowserRoutePartitionStorageScope } from '../../routing/partitions/browser-route-identity'
import { derivePairedRuntimeBrowserAuthorityIdentity } from '../leases/paired-runtime-browser-authority-identity'
import {
  getPreferredPairedRuntimeConnection,
  type KnownRuntimeEnvironment
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { ClientHostRouteIdentity } from './paired-runtime-browser-client-host-state'

export function pairedBrowserRouteIdentity(
  orcaProfileId: string,
  environment: KnownRuntimeEnvironment,
  authorityRuntimeId: string
) {
  const pairingRevision = environment.pairingRevision ?? environment.createdAt
  const connection = getPreferredPairedRuntimeConnection(environment)
  const storageScope = deriveBrowserRoutePartitionStorageScope({
    orcaProfileId,
    environmentId: environment.id
  })
  const authorityIdentity = derivePairedRuntimeBrowserAuthorityIdentity({
    orcaProfileId,
    environment,
    pairingRevision,
    authorityRuntimeId,
    connection
  })
  const routeIdentity: ClientHostRouteIdentity = {
    orcaProfileId,
    pairingRevision,
    storageScope,
    ...authorityIdentity,
    // Settings-level cookie imports target the server itself.
    executionHostIdentity: browserAuthorityExecutionHostStorageIdentity(storageScope),
    legacyExecutionHostIdentity: legacyBrowserNativeExecutionHostStorageIdentity(authorityRuntimeId)
  }
  return { pairingRevision, connection, routeIdentity, authorityIdentity }
}
