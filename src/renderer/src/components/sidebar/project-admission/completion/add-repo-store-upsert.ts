import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { claimAddedProjects } from '@/lib/spaces/claim-added-projects'
import { useAppStore } from '@/store/index'
import { mergeProjectCompatibilityForHostRepoChange } from '@/store/repos/repo-catalog-identity'
import { getRepoHostIdentity } from '../../../../../../shared/repository/repo-host-identity'

type AddedRepoOwner = {
  runtimeEnvironmentId?: string | null
}

function repoWithCapturedOwner(repo: Repo, owner: AddedRepoOwner): Repo {
  if (owner.runtimeEnvironmentId !== undefined) {
    const runtimeEnvironmentId = owner.runtimeEnvironmentId?.trim()
    return {
      ...repo,
      executionHostId: runtimeEnvironmentId
        ? toRuntimeExecutionHostId(runtimeEnvironmentId)
        : LOCAL_EXECUTION_HOST_ID
    }
  }
  return repo
}

export function upsertAddedRepoWithProjectHostSetup(
  repo: Repo,
  owner: AddedRepoOwner = {}
): { alreadyPresent: boolean; repo: Repo } {
  const state = useAppStore.getState()
  const ownedRepo = repoWithCapturedOwner(repo, owner)
  const repoIdentity = getRepoHostIdentity(ownedRepo)
  const alreadyPresent = state.repos.some((entry) => getRepoHostIdentity(entry) === repoIdentity)
  const repos = alreadyPresent
    ? state.repos.map((entry) => (getRepoHostIdentity(entry) === repoIdentity ? ownedRepo : entry))
    : [...state.repos, ownedRepo]

  // Direct IPC bypasses repo-slice compatibility projection; synchronize project-first state here.
  useAppStore.setState({
    repos,
    ...mergeProjectCompatibilityForHostRepoChange({
      previous: { projects: state.projects, projectHostSetups: state.projectHostSetups },
      nextRepos: repos,
      hostId: getRepoExecutionHostId(ownedRepo)
    })
  })
  if (!alreadyPresent) {
    claimAddedProjects(useAppStore.getState(), [ownedRepo.id])
  }
  return { alreadyPresent, repo: ownedRepo }
}
