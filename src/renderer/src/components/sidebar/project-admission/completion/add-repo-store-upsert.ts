import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { useAppStore } from '@/store/index'
import { mergeProjectCompatibilityForHostRepoChange } from '@/store/repos/repo-catalog-identity'
import { getManualRepoOrder, normalizeManualRepoOrder } from '#shared/repository/manual-repo-order'
import { getRepoHostIdentity } from '../../../../../../shared/repository/repo-host-identity'
import { normalizeRepoRow } from '#shared/repository/repo-row-normalization'

type AddedRepoOwner = {
  reposBeforeCreate?: readonly Repo[]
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
  const ownedRepo = repoWithCapturedOwner(normalizeRepoRow(repo), owner)
  const repoIdentity = getRepoHostIdentity(ownedRepo)
  const matches = (entry: Repo): boolean => getRepoHostIdentity(entry) === repoIdentity
  const alreadyPresent = (owner.reposBeforeCreate ?? state.repos).some(matches)
  const prepend = owner.reposBeforeCreate && !alreadyPresent && state.projectOrderBy === 'manual'
  const repos = prepend
    ? [ownedRepo, ...state.repos.filter((entry) => !matches(entry))]
    : state.repos.some(matches)
      ? state.repos.map((entry) => (matches(entry) ? ownedRepo : entry))
      : [...state.repos, ownedRepo]
  const manualRepoOrder = prepend
    ? normalizeManualRepoOrder([...getManualRepoOrder([ownedRepo]), ...state.manualRepoOrder])
    : undefined

  // Direct IPC bypasses repo-slice compatibility projection; synchronize project-first state here.
  useAppStore.setState({
    repos,
    ...(manualRepoOrder && { manualRepoOrder }),
    ...mergeProjectCompatibilityForHostRepoChange({
      previous: { projects: state.projects, projectHostSetups: state.projectHostSetups },
      nextRepos: repos,
      hostId: getRepoExecutionHostId(ownedRepo)
    })
  })
  if (manualRepoOrder) {
    window.api.ui.set({ manualRepoOrder }).catch(console.error)
  }
  return { alreadyPresent, repo: ownedRepo }
}
