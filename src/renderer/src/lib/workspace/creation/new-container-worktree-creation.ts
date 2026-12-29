import { moveProjectToContainer } from '@/runtime/hosts/container/move-project-to-container'
import { useAppStore } from '@/store'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { WorktreeCreationRequest } from './pending-worktree-creation'

/** Starts the container of the project, then points the request at it. Throws with a message for the user. */
export async function prepareNewContainerRequest(
  creationId: string,
  request: WorktreeCreationRequest,
  projectId: string
): Promise<WorktreeCreationRequest | null> {
  const isCancelled = (): boolean => !useAppStore.getState().pendingWorktreeCreations[creationId]
  const repoId = await moveProjectToContainer(projectId, isCancelled)
  const setup = useAppStore
    .getState()
    .projectHostSetups.find(
      (entry) => entry.repoId === repoId && entry.hostId !== LOCAL_EXECUTION_HOST_ID
    )
  if (isCancelled() || !setup) {
    return null
  }
  const prepared: WorktreeCreationRequest = {
    ...request,
    newContainer: undefined,
    repoId,
    executionHostId: setup.hostId,
    workspaceRunContext: {
      kind: 'workspace-run',
      projectId: setup.projectId,
      hostId: setup.hostId,
      projectHostSetupId: setup.id,
      repoId,
      path: setup.path
    },
    // Both name workspaces by their id on the Mac, which the container does not know.
    parentWorktreeId: undefined,
    submittedActiveWorkspace: undefined
  }
  useAppStore
    .getState()
    .updatePendingWorktreeCreation(creationId, { phase: 'fetching', request: prepared })
  return prepared
}
