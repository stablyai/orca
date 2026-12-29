import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { getProjectRuntimeSessionSummary } from '@/lib/workspace/activity/repository-runtime-session-summary'
import type { AppState } from '@/store/types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import type { ProjectHostSetup } from '#shared/project/project-types'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'

/** shortcut: only the icon marks Home, add a saved mark when another folder needs the House icon. */
export function isHomeProject(repo: Pick<Repo, 'kind' | 'repoIcon'>): boolean {
  return isFolderRepo(repo) && repo.repoIcon?.type === 'lucide' && repo.repoIcon.name === 'House'
}

export function localProjectSetups(
  setups: readonly ProjectHostSetup[],
  projectId: string
): ProjectHostSetup[] {
  return setups.filter(
    (setup) => setup.projectId === projectId && setup.hostId === LOCAL_EXECUTION_HOST_ID
  )
}

export function projectHasOpenTerminals(
  state: Pick<
    AppState,
    'projectHostSetups' | 'tabsByWorktree' | 'ptyIdsByTabId' | 'agentStatusByPaneKey'
  >,
  projectId: string
): boolean {
  return localProjectSetups(state.projectHostSetups, projectId).some(
    (setup) => getProjectRuntimeSessionSummary(state, setup.repoId).liveTerminalCount > 0
  )
}

const moves = new Map<string, Promise<string>>()

/**
 * Returns the id of the repo in the container. Throws with a message for the user.
 * The local project stays until its repos work in the container.
 */
export function moveProjectToContainer(
  projectId: string,
  isCancelled = (): boolean => false
): Promise<string> {
  // The user can create a second workspace during the start.
  const running = moves.get(projectId)
  if (running) {
    return running
  }
  const move = moveProject(projectId, isCancelled).finally(() => moves.delete(projectId))
  moves.set(projectId, move)
  return move
}

async function moveProject(projectId: string, isCancelled: () => boolean): Promise<string> {
  assertNoOpenTerminals(projectId)
  const created = await window.api.containerHosts.create({ projectId })
  const hostId = toRuntimeExecutionHostId(created.environmentId)
  const setups = localProjectSetups(useAppStore.getState().projectHostSetups, projectId)
  let repoId = ''
  const addedIds = new Map<string, string>()
  try {
    await refreshServers()
    for (const { setupId, path, kind } of created.repos) {
      const setup = setups.find((entry) => entry.id === setupId)
      // Not linked to the project id: without a GitHub remote, each host has its own id.
      const added = await useAppStore.getState().addRepoPath(path, kind, {
        runtimeEnvironmentId: created.environmentId,
        displayName: setup?.displayName
      })
      const updated =
        added &&
        (await useAppStore.getState().updateRepo(
          added.id,
          // Without `show`, the existing worktrees stay hidden.
          { worktreeBasePath: created.worktreeFolder, externalWorktreeVisibility: 'show' },
          { hostId }
        ))
      if (!updated) {
        throw addFailed(path)
      }
      await useAppStore.getState().fetchWorktrees(added.id, { executionHostId: hostId })
      repoId = added.id
      if (setup) {
        addedIds.set(setup.repoId, added.id)
      }
    }
    if (created.members.length > 0) {
      const project = useAppStore
        .getState()
        .projectHostSetups.find((entry) => entry.repoId === repoId && entry.hostId === hostId)
      const members = created.members.map(({ repoId: localId = '', ...member }) => ({
        ...member,
        // The server does not know a repo that is also a project of its own on this Mac.
        ...(addedIds.has(localId) ? { repoId: addedIds.get(localId) } : { sourceHostId: hostId })
      }))
      if (
        !project ||
        !(await useAppStore.getState().updateProject(project.projectId, { members }, hostId))
      ) {
        throw addFailed(created.members.map((member) => member.displayName).join(', '))
      }
    }
    // The first start takes minutes, so a terminal can be open again.
    assertNoOpenTerminals(projectId)
    if (isCancelled()) {
      throw new Error(translate('containerHost.cancelled', 'The start was cancelled.'))
    }
  } catch (error) {
    await window.api.runtimeEnvironments.remove({ selector: created.environmentId })
    await refreshServers()
    throw error
  }
  for (const { repoId: localRepoId } of setups) {
    await useAppStore
      .getState()
      .removeProject(localRepoId, { hostId: LOCAL_EXECUTION_HOST_ID, errorFeedback: 'toast' })
  }
  if (localProjectSetups(useAppStore.getState().projectHostSetups, projectId).length > 0) {
    throw new Error(
      translate(
        'containerHost.stillLocal',
        'The container works, but the project still runs on this Mac too. Remove it from this Mac in the project settings.'
      )
    )
  }
  return repoId
}

function assertNoOpenTerminals(projectId: string): void {
  if (projectHasOpenTerminals(useAppStore.getState(), projectId)) {
    throw new Error(
      translate('containerHost.closeTerminals', 'Close the terminals of this project first.')
    )
  }
}

function addFailed(path: string): Error {
  return new Error(
    translate('containerHost.addFailed', 'Orca could not add {{path}} to the container.', { path })
  )
}

async function refreshServers(): Promise<void> {
  const { setRuntimeEnvironments, readRuntimeHostStatusSnapshots } = useAppStore.getState()
  setRuntimeEnvironments(await window.api.runtimeEnvironments.list())
  await readRuntimeHostStatusSnapshots()
}
