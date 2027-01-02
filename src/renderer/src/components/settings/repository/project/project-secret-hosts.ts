import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { isRuntimeHostKnownUnreachable } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { getProjectHostSetupProjectionFromState } from '@/store/projects/project-host-setup-selector'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { AppState } from '@/store/types'

export type ProjectSecretComputer = { id: ExecutionHostId; label: string }

/** The computers `updateProject` writes config to, the picked one included; SSH machines keep no secrets. */
export function selectProjectSecretHostIds(
  state: Pick<AppState, 'repos' | 'projects' | 'projectHostSetups'>,
  projectId: string | undefined,
  pickedHostId: ExecutionHostId
): ExecutionHostId[] {
  const { setups } = getProjectHostSetupProjectionFromState(state)
  const picked = setups.filter((setup) => setup.hostId === pickedHostId)
  const ids = [...state.projectHostSetups, ...picked]
    .filter((setup) => setup.projectId === projectId)
    .map((setup) => setup.hostId)
    .filter((id) => parseExecutionHostId(id)?.kind !== 'ssh')
  return ids.length > 0 ? [...new Set(ids)] : [LOCAL_EXECUTION_HOST_ID]
}

export function isProjectSecretHostOffline(hostId: ExecutionHostId): boolean {
  const host = parseExecutionHostId(hostId)
  return (
    host?.kind === 'runtime' &&
    isRuntimeHostKnownUnreachable(readRuntimeHostStatusEntry(host.environmentId)?.snapshot)
  )
}
