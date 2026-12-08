import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  getProjectGroupingForRepo,
  type ProjectGroupingIndex
} from '../../../../../../shared/sidebar-list/sections/project-section-grouping'

/** One sidebar project section's filter row; every host copy of the project selects together. */
export type ProjectFilterEntry = {
  key: string
  label: string
  repo: Repo
  repoIds: string[]
  allRemote: boolean
}

// Why: the sidebar groups one project's host copies under one header, so the filter must list them once.
export function buildProjectFilterEntries(
  repos: readonly Repo[],
  projectIndex: ProjectGroupingIndex | null
): ProjectFilterEntry[] {
  const repoMap = new Map(repos.map((repo) => [repo.id, repo]))
  const byKey = new Map<string, ProjectFilterEntry>()
  for (const repo of repos) {
    const grouping = getProjectGroupingForRepo(repo.id, repoMap, projectIndex)
    const entry = byKey.get(grouping.key)
    if (entry) {
      entry.repoIds.push(repo.id)
      entry.allRemote &&= Boolean(repo.connectionId)
      continue
    }
    byKey.set(grouping.key, {
      key: grouping.key,
      label: grouping.label,
      repo: grouping.repo ?? repo,
      repoIds: [repo.id],
      allRemote: Boolean(repo.connectionId)
    })
  }
  return [...byKey.values()]
}
