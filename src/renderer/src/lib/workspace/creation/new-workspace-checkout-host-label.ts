import type { ProjectHostSetup } from '../../../../../shared/project/project-types'
import {
  getExecutionHostLabel,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'

// Why: a remote host's checkouts can share a name and path with this Mac's, so name the host.
export function getCheckoutDetail(
  setup: Pick<ProjectHostSetup, 'hostId' | 'path'>,
  hostLabelById: ReadonlyMap<ExecutionHostId, string>
): string {
  if (setup.hostId === LOCAL_EXECUTION_HOST_ID) {
    return setup.path
  }
  return `${getSetupHostLabel(setup.hostId, hostLabelById)} · ${setup.path}`
}

export function getSetupHostLabel(
  hostId: ExecutionHostId,
  hostLabelById: ReadonlyMap<ExecutionHostId, string>
): string {
  return hostLabelById.get(hostId)?.trim() || getExecutionHostLabel(hostId)
}
