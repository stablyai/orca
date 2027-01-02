import type { AgentListStatus } from '#shared/agent-status/presentation/agent-list-status'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import { groupedBy } from '#shared/collections/grouped-by'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  folderWorkspaceRepoId,
  projectGroupIdFromRepoId
} from '#shared/folder-workspaces/folder-workspace-worktree'
import { isThreadHomeWorktree } from '#shared/folder-workspaces/thread-home-worktree'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import type { Repo } from '#shared/repository/repo-types'
import { getProjectHeaderHostRepos } from '#shared/sidebar-list/hosts/host-labels'
import type { PendingCreationRef } from '#shared/sidebar-list/row-types'
import { projectGroupIdsHiddenWhenEmpty } from '#shared/sidebar-list/sections/empty-project-group-twins'
import { getProjectGroupHeaderKey } from '#shared/sidebar-list/sections/group-keys'
import { getProjectGroupOccurrencePaths } from '#shared/sidebar-list/sections/project-group-sections'
import { walkProjectGroupTree } from '#shared/sidebar-list/sections/project-group-tree'
import { buildProjectGroupingIndex } from '#shared/sidebar-list/sections/project-grouping-index'
import {
  buildProjectSections,
  type ProjectGroupingModel
} from '#shared/sidebar-list/sections/project-section-grouping'
import {
  getLogicalRepoOrderRankById,
  withRepoSectionDisplayLabels
} from '#shared/sidebar-list/sections/project-section-order'
import { groupPendingCreationsByRepo } from '#shared/sidebar-list/sections/row-builders'
import type { ProjectOrderBy } from '#shared/ui-chrome/ui-chrome-types'
import type { Worktree } from '#shared/worktree/types'
import type { SidebarHeaderVisual } from '../../worktree-list/rows/header-visuals'
import type { SidebarThread } from '../thread-record'

export type ThreadListContent = {
  threads: readonly SidebarThread[]
  /** Workspaces that have no thread in the list. */
  workspaces: readonly Worktree[]
  /** Workspaces still being created, or whose creation failed; no filter hides them. */
  pending?: readonly PendingCreationRef[]
}

type ThreadListCatalog = {
  repos: readonly Repo[]
  repoMap: Map<string, Repo>
  projectGroups: readonly ProjectGroup[]
  projectGrouping: ProjectGroupingModel
  projectOrderBy: ProjectOrderBy
  /** Projects with no workspace to open; each still gets its heading. */
  emptyRepoIds: ReadonlySet<string>
  /** A project filter also drops the project groups it empties. */
  hideEmptyGroups: boolean
}

export type ThreadListHeading = {
  key: string
  label: string
  /** How many project groups it sits in. */
  depth: number
  repo?: Repo
  /** Each host's own copy of a project that spans hosts. */
  hostRepos?: ReadonlyMap<ExecutionHostId, Repo>
  /** Every row sits on the project's own host, so New stays there. */
  pinHost?: boolean
  projectGroup?: ProjectGroup
  agentStatus?: AgentListStatus
  /** A pull request lane's icon; null draws none. */
  visual?: SidebarHeaderVisual | null
}

/** Lists a heading and says whether it is open; `under` is every thread it hides when it is not. */
type AddHeading = (
  heading: ThreadListHeading,
  content: ThreadListContent,
  under: Pick<ThreadListContent, 'threads' | 'pending'>
) => boolean

/** Arranges what the thread list holds in the workspace cards' own project tree: the same groups,
 *  order, names and depth. */
export function arrangeThreadListProjects(
  { threads, workspaces, pending = [] }: ThreadListContent,
  catalog: ThreadListCatalog,
  lastActivityAt: (thread: SidebarThread) => number
): {
  noProject: ThreadListContent
  walk: (add: AddHeading) => void
} {
  const { repos, repoMap, projectGroups, projectOrderBy } = catalog
  const threadsByRepo = groupedBy(threads, (thread) => thread.worktree.repoId)
  const workspacesByRepo = groupedBy(workspaces, (worktree) => worktree.repoId)
  const pendingByRepo = groupPendingCreationsByRepo(pending)
  const contentOf = (repoIds: Iterable<string>): ThreadListContent => {
    const ids = [...repoIds]
    return {
      threads: ids.flatMap((id) => threadsByRepo.get(id) ?? []),
      workspaces: ids.flatMap((id) => workspacesByRepo.get(id) ?? []),
      pending: ids.flatMap((id) => pendingByRepo.get(id) ?? [])
    }
  }
  const projectIndex = buildProjectGroupingIndex(catalog.projectGrouping)
  const repoOrder = getLogicalRepoOrderRankById(repos.map((repo) => repo.id))
  const sections = buildProjectSections({
    items: threads
      .filter((thread) => projectGroupIdFromRepoId(thread.worktree.repoId) === null)
      .map((thread) => ({ thread, lastActivityAt: lastActivityAt(thread) })),
    repoIdOf: (item) => item.thread.worktree.repoId,
    repoMap,
    projectIndex,
    placeholderRepoIds: [...workspacesByRepo.keys(), ...catalog.emptyRepoIds],
    pendingRepoIds: pendingByRepo.keys(),
    repoOrder,
    projectOrderBy
  })
  /** A project group's own folder workspaces, listed before its projects. */
  const folderContent = (groupId: string) => contentOf([folderWorkspaceRepoId(groupId)])

  const paths = getProjectGroupOccurrencePaths(projectGroups)
  const rowsUnder = new Map<string, { threads: SidebarThread[]; pending: PendingCreationRef[] }>()
  const addUnder = (
    groupId: string | null | undefined,
    own: Pick<ThreadListContent, 'threads' | 'pending'>
  ): void => {
    for (let path = paths.get(groupId ?? ''); path; path = path.parent) {
      let under = rowsUnder.get(path.key)
      if (!under) {
        under = { threads: [], pending: [] }
        rowsUnder.set(path.key, under)
      }
      for (const thread of own.threads) {
        under.threads.push(thread)
      }
      for (const creation of own.pending ?? []) {
        under.pending.push(creation)
      }
    }
  }
  for (const { id } of projectGroups) {
    addUnder(id, folderContent(id))
  }
  for (const [, section] of sections) {
    addUnder(section.repo?.projectGroupId, {
      threads: section.items.map((item) => item.thread),
      pending: [...section.repoIds].flatMap((id) => pendingByRepo.get(id) ?? [])
    })
  }

  const addProjects = (add: AddHeading, entries: typeof sections, depth: number): void => {
    for (const [key, { label, repo, repoIds, items }] of entries) {
      const own = items.map((item) => item.thread)
      const content = { ...contentOf(repoIds), threads: own }
      const worktrees = [...own.map((thread) => thread.worktree), ...content.workspaces]
      const hostRepos = getProjectHeaderHostRepos({
        group: { label, repo, repoIds, items: worktrees },
        repoMap,
        repoOf: ({ repoId, hostId }) =>
          (hostId && findIndexedRepoOwnerForHost(repos, repoId, hostId)) || repoMap.get(repoId),
        noticeRepoOf: () => [],
        hasPendingCreation: (repoId) => pendingByRepo.has(repoId),
        defaultHostId: LOCAL_EXECUTION_HOST_ID
      })
      add(
        {
          key: `threads:${key}`,
          label,
          depth,
          repo,
          hostRepos,
          pinHost: !hostRepos && worktrees.length > 0
        },
        content,
        content
      )
    }
  }
  const walk = (add: AddHeading): void => {
    if (projectGroups.length === 0) {
      addProjects(add, withRepoSectionDisplayLabels(sections), 0)
      return
    }
    walkProjectGroupTree(
      {
        entries: sections,
        projectGroups,
        folderCountByGroupId: new Map(
          projectGroups.map(({ id }) => [id, Object.values(folderContent(id)).flat().length])
        ),
        folderActivityByGroupId: new Map(
          projectGroups.flatMap(({ id }) => {
            const times = folderContent(id).threads.map(lastActivityAt)
            return times.length > 0 ? [[id, Math.max(...times)] as const] : []
          })
        ),
        hideEmptyGroups: catalog.hideEmptyGroups,
        hiddenGroupIds: projectGroupIdsHiddenWhenEmpty(
          {
            groupBy: 'repo',
            projectGroups,
            repos,
            repoMap,
            defaultHostId: LOCAL_EXECUTION_HOST_ID
          },
          sections.map(([key, section]) => [key, { ...section, items: [], activityItems: [] }]),
          projectIndex
        ),
        projectOrderBy,
        repoOrder
      },
      {
        group: (projectGroup, depth) => {
          const key = getProjectGroupHeaderKey(projectGroup.id)
          return add(
            { key: `threads:${key}`, label: projectGroup.name, depth, projectGroup },
            folderContent(projectGroup.id),
            rowsUnder.get(key) ?? { threads: [] }
          )
        },
        projects: (entries, depth) => addProjects(add, entries, depth)
      }
    )
  }

  const groups: Parameters<AddHeading>[] = []
  walk((...args) => {
    groups.push(args)
    return true
  })
  const listed = new Set([
    ...projectGroups.map(({ id }) => folderWorkspaceRepoId(id)),
    ...sections.flatMap(([, { repoIds }]) => [...repoIds])
  ])
  return {
    noProject: {
      threads: threads.filter(({ worktree: { repoId } }) => !listed.has(repoId)),
      workspaces: workspaces.filter(isThreadHomeWorktree)
    },
    walk: (add) => {
      let foldedDepth: number | undefined
      for (const [heading, content, under] of groups) {
        if (foldedDepth !== undefined && heading.depth > foldedDepth) {
          continue
        }
        foldedDepth = add(heading, content, under) ? undefined : heading.depth
      }
    }
  }
}
