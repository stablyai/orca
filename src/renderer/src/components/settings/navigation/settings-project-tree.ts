import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../shared/execution-host/execution-host'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { walkProjectGroupTree } from '../../../../../shared/sidebar-list/sections/project-group-tree'
import type { ProjectSectionEntry } from '../../../../../shared/sidebar-list/sections/project-section-grouping'
import {
  getLogicalRepoOrderRankById,
  type ActivityItem
} from '../../../../../shared/sidebar-list/sections/project-section-order'
import {
  projectGroupHookOwner,
  projectGroupHookTrustKey
} from '../../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import {
  MAX_PROJECT_GROUP_HEADER_DEPTH,
  PROJECT_GROUP_HEADER_INDENT
} from '@/components/sidebar/worktree-list/rows/indentation'
import type { SettingsProject } from './settings-project-list'
import type { SettingsProjectNavSection } from './SettingsProjectNavRow'

export const SETTINGS_NAV_BASE_PADDING = 12
export const SETTINGS_CHECKOUT_EXTRA_INDENT = 24

const EMPTY_FOLDER_COUNTS: ReadonlyMap<string, number> = new Map()

export type SettingsProjectGroupTreeNode = {
  kind: 'group'
  group: ProjectGroup
  depth: number
  /** Section ID for the folder-backed group's Scripts page, when hook-supported. */
  scriptsSectionId?: string
  children: SettingsProjectTreeNode[]
}

export type SettingsProjectRepoTreeNode = {
  kind: 'repo'
  section: SettingsProjectNavSection
  depth: number
}

export type SettingsProjectTreeNode = SettingsProjectGroupTreeNode | SettingsProjectRepoTreeNode

export function getSettingsProjectNavPaddingStart(depth: number, extra = 0): number {
  const clampedDepth = Math.min(Math.max(0, Math.floor(depth)), MAX_PROJECT_GROUP_HEADER_DEPTH)
  return SETTINGS_NAV_BASE_PADDING + clampedDepth * PROJECT_GROUP_HEADER_INDENT + extra
}

export function getSettingsGroupSectionId(ownerId: string): string {
  return `group-${encodeURIComponent(ownerId)}`
}

function getHostScopedRepoKey(hostId: string, repoId: string): string {
  return `${hostId}\0${repoId}`
}

function indexRepos(repos: readonly Repo[]): {
  reposByHostAndId: Map<string, Repo>
  reposById: Map<string, Repo>
} {
  const reposByHostAndId = new Map<string, Repo>()
  const reposById = new Map<string, Repo>()
  for (const repo of repos) {
    const hostKey = getHostScopedRepoKey(getRepoExecutionHostId(repo), repo.id)
    if (!reposByHostAndId.has(hostKey)) {
      reposByHostAndId.set(hostKey, repo)
    }
    if (!reposById.has(repo.id)) {
      reposById.set(repo.id, repo)
    }
  }
  return { reposByHostAndId, reposById }
}

/** Pre-index repos once so multi-project header lookups stay linear. */
export function createSettingsProjectHeaderRepoLookup(
  repos: readonly Repo[]
): (project: SettingsProject) => Repo | undefined {
  const { reposByHostAndId, reposById } = indexRepos(repos)
  const repoOrder = getLogicalRepoOrderRankById(repos.map((repo) => repo.id))
  return (project) => selectHeaderRepoFromIndex(project, reposByHostAndId, reposById, repoOrder)
}

/** Pick the checkout the sidebar uses for a project's header: local first, then earliest catalog rank. */
export function getSettingsProjectHeaderRepo(
  project: SettingsProject,
  repos: readonly Repo[],
  repoOrder?: ReadonlyMap<string, number>
): Repo | undefined {
  const { reposByHostAndId, reposById } = indexRepos(repos)
  const order = repoOrder ?? getLogicalRepoOrderRankById(repos.map((repo) => repo.id))
  return selectHeaderRepoFromIndex(project, reposByHostAndId, reposById, order)
}

function selectHeaderRepoFromIndex(
  project: SettingsProject,
  reposByHostAndId: ReadonlyMap<string, Repo>,
  reposById: ReadonlyMap<string, Repo>,
  repoOrder: ReadonlyMap<string, number>
): Repo | undefined {
  let bestLocal: Repo | undefined
  let bestLocalRank = Number.POSITIVE_INFINITY
  let bestAny: Repo | undefined
  let bestAnyRank = Number.POSITIVE_INFINITY

  for (const setup of project.setups) {
    const repo =
      reposByHostAndId.get(getHostScopedRepoKey(setup.hostId, setup.repoId)) ??
      reposById.get(setup.repoId)
    if (!repo) {
      continue
    }
    const rank = repoOrder.get(repo.id) ?? Number.POSITIVE_INFINITY
    if (setup.hostId === LOCAL_EXECUTION_HOST_ID) {
      if (!bestLocal || rank < bestLocalRank) {
        bestLocal = repo
        bestLocalRank = rank
      }
    }
    if (!bestAny || rank < bestAnyRank) {
      bestAny = repo
      bestAnyRank = rank
    }
  }

  return bestLocal ?? bestAny
}

type SettingsWalkEntry = ProjectSectionEntry<ActivityItem, Repo> & {
  section: SettingsProjectNavSection
}

export function buildSettingsProjectTree(args: {
  repoSections: readonly SettingsProjectNavSection[]
  repos: readonly Repo[]
  projectGroups: readonly ProjectGroup[]
  hookSettingsGroups: readonly ProjectGroup[]
}): SettingsProjectTreeNode[] {
  const { reposByHostAndId, reposById } = indexRepos(args.repos)
  const repoOrder = getLogicalRepoOrderRankById(args.repos.map((repo) => repo.id))
  const scriptsSectionIdByGroupKey = new Map<string, string>()
  for (const group of args.hookSettingsGroups) {
    const owner = projectGroupHookOwner(group)
    if (owner) {
      scriptsSectionIdByGroupKey.set(owner.id, getSettingsGroupSectionId(owner.id))
    }
  }

  const entries: [string, SettingsWalkEntry][] = []
  for (const section of args.repoSections) {
    if (!section.project) {
      continue
    }
    const headerRepo = selectHeaderRepoFromIndex(
      section.project,
      reposByHostAndId,
      reposById,
      repoOrder
    )
    entries.push([
      section.id,
      {
        label: section.title,
        items: [],
        repo: headerRepo,
        repoIds: new Set(section.project.setups.map((setup) => setup.repoId)),
        section
      }
    ])
  }

  const roots: SettingsProjectTreeNode[] = []
  const groupStack: { depth: number; children: SettingsProjectTreeNode[] }[] = []

  const appendAtDepth = (depth: number, node: SettingsProjectTreeNode): void => {
    while (groupStack.length > 0 && (groupStack.at(-1)?.depth ?? -1) >= depth) {
      groupStack.pop()
    }
    const target = groupStack.at(-1)?.children ?? roots
    target.push(node)
  }

  walkProjectGroupTree(
    {
      entries,
      projectGroups: args.projectGroups,
      folderCountByGroupId: EMPTY_FOLDER_COUNTS,
      hideEmptyGroups: false,
      projectOrderBy: 'manual',
      repoOrder
    },
    {
      group: (group, depth) => {
        const scriptsSectionId = scriptsSectionIdByGroupKey.get(projectGroupHookTrustKey(group))
        const node: SettingsProjectGroupTreeNode = {
          kind: 'group',
          group,
          depth,
          ...(scriptsSectionId ? { scriptsSectionId } : {}),
          children: []
        }
        appendAtDepth(depth, node)
        groupStack.push({ depth, children: node.children })
        return true
      },
      projects: (projectEntries, depth) => {
        for (const [, entry] of projectEntries) {
          appendAtDepth(depth, {
            kind: 'repo',
            section: entry.section,
            depth
          })
        }
      }
    }
  )

  return roots
}

/** Map each section inside a group (repos and Scripts pages) to the ancestor group IDs enclosing it. */
export function buildSettingsProjectGroupAncestors(
  nodes: readonly SettingsProjectTreeNode[]
): Map<string, readonly string[]> {
  const ancestorsBySectionId = new Map<string, readonly string[]>()
  const visit = (children: readonly SettingsProjectTreeNode[], path: readonly string[]): void => {
    for (const node of children) {
      if (node.kind === 'group') {
        const nextPath = [...path, node.group.id]
        if (node.scriptsSectionId) {
          ancestorsBySectionId.set(node.scriptsSectionId, nextPath)
        }
        visit(node.children, nextPath)
      } else if (path.length > 0) {
        ancestorsBySectionId.set(node.section.id, path)
      }
    }
  }
  visit(nodes, [])
  return ancestorsBySectionId
}
