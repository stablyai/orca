import {
  getRepoExecutionHostIdOrDefault,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  getProjectIdentityKey,
  isRepoKeyedProjectId
} from '#shared/project/host-setup/project-host-setup-projection'
import { getRepoHostIdentityForParts } from '#shared/repository/repo-host-identity'
import type { Repo } from '#shared/repository/repo-types'
import {
  buildProjectGroupingIndex,
  getProjectGroupingForRepo,
  getProjectHeaderRevealTarget,
  type ProjectGroupingModel
} from '#shared/sidebar-list/sections/project-section-grouping'

export function buildPaletteProjectTargets(
  repos: readonly Repo[],
  grouping: ProjectGroupingModel,
  defaultHostId: ExecutionHostId
) {
  const repoById = new Map(repos.map((repo) => [repo.id, repo]))
  const projectIndex = buildProjectGroupingIndex(grouping)
  const reposByIdAndHost = new Map<string, Map<ExecutionHostId, Repo>>()
  for (const repo of repos) {
    const hostId = getRepoExecutionHostIdOrDefault(repo, defaultHostId)
    const checkouts = reposByIdAndHost.get(repo.id) ?? new Map<ExecutionHostId, Repo>()
    checkouts.set(hostId, repo)
    reposByIdAndHost.set(repo.id, checkouts)
  }

  const setupByIdentity = new Map(
    grouping.projectHostSetups.map((setup) => [
      getRepoHostIdentityForParts(setup.repoId, setup.hostId),
      setup
    ])
  )

  const targetsByRepoId = new Map(
    [...repoById].map(([id, repo]) => {
      const target = getProjectHeaderRevealTarget(id, repoById, grouping)
      return [id, [{ repo, target, filterId: id, key: target.key }]]
    })
  )
  const splitRepoIds = new Set<string>()
  for (const [id, checkouts] of reposByIdAndHost) {
    if (checkouts.size < 2) {
      continue
    }
    const entries = [...checkouts].map(([hostId, repo]) => {
      const filterId = getRepoHostIdentityForParts(id, hostId)
      const setup = setupByIdentity.get(filterId)
      const index = projectIndex
        ? { ...projectIndex, setupByRepoId: new Map(setup ? [[id, setup]] : []) }
        : null
      const target = getProjectGroupingForRepo(id, new Map([[id, repo]]), index)
      const projectId = target.projectId ?? getProjectIdentityKey(repo)
      return { repo, target, projectId, filterId }
    })
    const { projectId } = entries[0]
    // A projected repo:<id> alone is not evidence that the hosts share a project.
    const explicitlyLinked = entries.some(({ repo }) => repo.linkedFolderProjectId === projectId)
    const sharedProject =
      (!isRepoKeyedProjectId(projectId) || explicitlyLinked) &&
      entries.every(
        (entry) =>
          entry.projectId === projectId &&
          (!entry.target.projectId || entry.target.key === `project:${projectId}`)
      )
    if (sharedProject) {
      continue
    }

    splitRepoIds.add(id)
    targetsByRepoId.set(
      id,
      entries.map(({ repo, target, projectId, filterId }) => ({
        repo,
        target: isRepoKeyedProjectId(projectId) ? { ...target, label: repo.displayName } : target,
        filterId,
        key: `checkout:${filterId}`
      }))
    )
  }
  return { repoById, targetsByRepoId, splitRepoIds }
}
