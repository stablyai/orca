import type { HostRunLocationView } from './use-host-run-location'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export type HostFleetDestination = { target: RuntimeClientTarget; label?: string; hostId?: string }

/** Where a host chip opens Fleet: the host's own Fleet when it runs one, else the Fleet of the
 *  coordinator that registers it, with the host's row opened. */
export function hostFleetDestination(view: HostRunLocationView): HostFleetDestination | null {
  const { location, registry, ownFleet } = view
  if (ownFleet) {
    // Why: every paired server is in this computer's registry too; its own Fleet wins over that row.
    const parsed = parseExecutionHostId(location.hostId)
    return parsed?.kind === 'runtime'
      ? {
          target: { kind: 'environment', environmentId: parsed.environmentId },
          label: location.name
        }
      : { target: { kind: 'local' } }
  }
  return registry ? { target: registry.coordinator, hostId: registry.environmentId } : null
}
