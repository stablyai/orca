import { walkProjectGroupTree } from '#shared/sidebar-list/sections/project-group-tree'
import type { ProjectSectionEntry } from '#shared/sidebar-list/sections/project-section-grouping'
import {
  getLogicalRepoOrderRankById,
  orderProjectSections,
  type ActivityItem
} from '#shared/sidebar-list/sections/project-section-order'
import type { Repo } from '#shared/repository/repo-types'
import type {
  BuildNewWorkspaceCreateTargetOptionsInput,
  NewWorkspaceProjectOption
} from './new-workspace-project-options'

export function startPageSidebarOrder(
  listed: readonly NewWorkspaceProjectOption[],
  repos: readonly Repo[],
  {
    projectGroups,
    projectHostSetups
  }: Pick<BuildNewWorkspaceCreateTargetOptionsInput, 'projectGroups' | 'projectHostSetups'>
): NewWorkspaceProjectOption[] {
  const repoOrder = getLogicalRepoOrderRankById(repos.map((repo) => repo.id))
  const sections = new Map<string, ProjectSectionEntry<ActivityItem>>()
  const folders = new Map<string, string>()
  const remaining = new Map(listed.map((option) => [option.id, option]))
  for (const option of listed) {
    if (option.kind === 'project-group') {
      folders.set(option.projectGroupId, option.id)
    } else {
      sections.set(option.id, {
        label: option.displayName,
        repo: option.repo,
        repoIds: new Set(option.repo ? [option.repo.id] : []),
        items: []
      })
    }
  }
  // A combined project follows its first checkout in the sidebar, even on another host.
  for (const setup of projectHostSetups) {
    if (setup.setupState === 'ready') {
      sections.get(setup.projectId)?.repoIds.add(setup.repoId)
    }
  }
  const repoMap = new Map(repos.map((repo) => [repo.id, repo]))
  const entries = orderProjectSections(sections, repoMap, repoOrder, 'manual')
  const ranked: NewWorkspaceProjectOption[] = []
  function append(id: string) {
    const option = remaining.get(id)
    if (option) {
      ranked.push(option)
      remaining.delete(id)
    }
  }
  walkProjectGroupTree(
    {
      entries,
      projectGroups,
      folderCountByGroupId: new Map(),
      projectOrderBy: 'manual',
      repoOrder
    },
    {
      group(group) {
        const id = folders.get(group.id)
        if (id) {
          append(id)
        }
        return true
      },
      projects(rows) {
        for (const [id] of rows) {
          append(id)
        }
      }
    }
  )
  return [...ranked, ...remaining.values()]
}
