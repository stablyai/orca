import { getRepoHostIdentity } from '#shared/repository/repo-host-identity'
import type { Repo } from '#shared/repository/repo-types'
import {
  buildProjectGroupingIndex,
  getProjectGroupingForRepo,
  getProjectHeaderRevealTarget,
  type ProjectGroupingModel
} from '#shared/sidebar-list/sections/project-section-grouping'

export function buildPaletteProjectTargets(repos: readonly Repo[], grouping: ProjectGroupingModel) {
  const byIdentity = new Map(repos.map((repo) => [getRepoHostIdentity(repo), repo]))
  const repoMap = new Map<string, Repo>()
  const twinIds = new Set<string>()
  for (const repo of byIdentity.values()) {
    if (repoMap.has(repo.id)) {
      twinIds.add(repo.id)
    }
    repoMap.set(repo.id, repo)
  }

  const projectIndex = buildProjectGroupingIndex(grouping)
  const setupByIdentity = new Map(
    grouping.projectHostSetups.map((setup) => [
      getRepoHostIdentity({ id: setup.repoId, executionHostId: setup.hostId }),
      setup
    ])
  )
  return [...byIdentity].map(([identity, repo]) => {
    const twin = twinIds.has(repo.id)
    // Keep the sidebar's grouping rules, but resolve an ambiguous registration on its own host.
    const setup = twin ? setupByIdentity.get(identity) : undefined
    const repoIndex =
      twin && projectIndex
        ? { ...projectIndex, setupByRepoId: new Map(setup ? [[repo.id, setup]] : []) }
        : projectIndex
    const target = twin
      ? getProjectGroupingForRepo(repo.id, new Map([[repo.id, repo]]), repoIndex)
      : getProjectHeaderRevealTarget(repo.id, repoMap, grouping)
    const separateTwin = twin && target.key !== `project:${target.projectId}`
    return {
      repo,
      identity,
      target,
      separateTwin,
      twin,
      key: separateTwin ? `checkout:${identity}` : target.key
    }
  })
}
