import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { isProjectsHiddenHost } from '#shared/project/catalog/hidden-projects'
import { getProjectHostSetupProjectionFromState } from '@/store/projects/project-host-setup-selector'
import type { AppState } from '@/store/types'

/** The project's computers as the picker at the top resolves them; SSH machines keep no secrets. */
export function selectProjectSecretHostIds(
  state: Pick<AppState, 'repos' | 'projects' | 'projectHostSetups'>,
  projectId: string | undefined
): ExecutionHostId[] {
  const ids = new Set(
    getProjectHostSetupProjectionFromState(state)
      .setups.filter((setup) => setup.projectId === projectId)
      .map((setup) => setup.hostId)
      .filter((id) => parseExecutionHostId(id)?.kind !== 'ssh' && !isProjectsHiddenHost(id))
  )
  return ids.size > 0 ? [...ids] : [LOCAL_EXECUTION_HOST_ID]
}
