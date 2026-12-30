import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type { WorktreeCreationRequest } from './pending-worktree-creation'

/** Starts a container for this workspace and points the request at it. Throws with a message for the user. */
export async function prepareNewContainerRequest(
  request: WorktreeCreationRequest
): Promise<WorktreeCreationRequest> {
  const { runtimeId, environmentId, repoId } = await window.api.containerHosts.create({
    repoId: request.repoId,
    workspaceName: request.displayName ?? request.name
  })
  const prepared: WorktreeCreationRequest = {
    ...request,
    newContainer: undefined,
    repoId,
    executionHostId: toRuntimeExecutionHostId(environmentId),
    ephemeralVmRuntimeId: runtimeId,
    ephemeralVmRuntimeEnvironmentId: environmentId,
    // Both name workspaces by their id on this Mac, which the container does not know.
    parentWorktreeId: undefined,
    submittedActiveWorkspace: undefined
  }
  const { setRuntimeEnvironments, readRuntimeHostStatusSnapshots, fetchRepos } =
    useAppStore.getState()
  try {
    setRuntimeEnvironments(await window.api.runtimeEnvironments.list())
    await readRuntimeHostStatusSnapshots()
    await fetchRepos({ runtimeEnvironmentId: environmentId, throwOnError: true })
    const hostId = toRuntimeExecutionHostId(environmentId)
    const setup = useAppStore
      .getState()
      .projectHostSetups.find((entry) => entry.repoId === repoId && entry.hostId === hostId)
    if (!setup) {
      throw new Error(
        translate('containerHost.projectMissing', 'The project of the container is missing.')
      )
    }
    prepared.workspaceRunContext = {
      kind: 'workspace-run',
      projectId: setup.projectId,
      hostId,
      projectHostSetupId: setup.id,
      repoId,
      path: setup.path
    }
    return prepared
  } catch (error) {
    await window.api.ephemeralVm.cleanup({ runtimeId })
    throw error
  }
}
