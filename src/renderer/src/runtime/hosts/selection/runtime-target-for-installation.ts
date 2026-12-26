import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  buildCrossStoreLineageView,
  OWN_LINEAGE_STORE_KEY
} from '../../../../../shared/worktree/lineage/cross-store-lineage-resolution'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** This window's connection to the Orca with this installation id, by the identity each host last
 *  verified; null when the window has none or that host is offline, 'unsure' when several hosts claim
 *  the id, since a server reports its own. */
export function runtimeTargetForInstallation(
  state: Pick<AppState, 'ownLineageInstallationId' | 'removedRuntimeEnvironmentIds'>,
  statuses: RuntimeStatuses,
  installationId: string
): RuntimeClientTarget | 'unsure' | null {
  const view = buildCrossStoreLineageView({
    own: { installationId: state.ownLineageInstallationId, crossStoreLineageByChildKey: undefined },
    statusByEnvironmentId: statuses,
    removedEnvironmentIds: state.removedRuntimeEnvironmentIds,
    crossStoreLineageByEnvironmentId: new Map()
  })
  const claims = [...view].filter(([, store]) => store.installationId === installationId)
  if (claims.length > 1) {
    return 'unsure'
  }
  const storeKey = claims[0]?.[0]
  if (storeKey === undefined) {
    return null
  }
  if (storeKey === OWN_LINEAGE_STORE_KEY) {
    return { kind: 'local' }
  }
  // An offline host keeps its last verified id; only a host verified now is a connection.
  return statuses.get(storeKey)?.status ? { kind: 'environment', environmentId: storeKey } : null
}
