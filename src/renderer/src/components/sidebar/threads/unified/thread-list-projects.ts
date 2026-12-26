import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import type { StartPageState } from '@/store/slices/ui/start-page-state'
import { groupedBy } from '../../../../../../shared/collections/grouped-by'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  folderWorkspaceRepoId,
  projectGroupIdFromRepoId
} from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { isThreadHomeWorktree } from '../../../../../../shared/folder-workspaces/thread-home-worktree'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { getProjectHeaderHostRepos } from '../../../../../../shared/sidebar-list/hosts/host-labels'
import { projectGroupIdsHiddenWhenEmpty } from '../../../../../../shared/sidebar-list/sections/empty-project-group-twins'
import { getProjectGroupHeaderKey } from '../../../../../../shared/sidebar-list/sections/group-keys'
import { getProjectGroupOccurrencePaths } from '../../../../../../shared/sidebar-list/sections/project-group-sections'
import { walkProjectGroupTree } from '../../../../../../shared/sidebar-list/sections/project-group-tree'
import { buildProjectGroupingIndex } from '../../../../../../shared/sidebar-list/sections/project-grouping-index'
import {
  buildProjectSections,
  type ProjectGroupingModel
} from '../../../../../../shared/sidebar-list/sections/project-section-grouping'
import {
  getLogicalRepoOrderRankById,
  withRepoSectionDisplayLabels
} from '../../../../../../shared/sidebar-list/sections/project-section-order'
import type { ProjectOrderBy } from '../../../../../../shared/ui-chrome/ui-chrome-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { SidebarThread } from '../thread-record'

export type ThreadListContent = {
  threads: readonly SidebarThread[]
  drafts: readonly StartPageState[]
  /** Workspaces that have no thread in the list. */
  workspaces: readonly Worktree[]
}

export type ThreadListCatalog = {
  repos: readonly Repo[]
  repoMap: Map<string, Repo>
  projectGroups: readonly ProjectGroup[]
  projectGrouping: ProjectGroupingModel
  projectOrderBy: ProjectOrderBy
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
}

/** Lists a heading and says whether it is open; `under` is every thread it hides when it is not. */
type AddHeading = (
  heading: ThreadListHeading,
  content: ThreadListContent,
  under: readonly SidebarThread[]
) => boolean

function draftRepoId({ draft }: StartPageState): string | null {
  return draft.projectGroupId ? folderWorkspaceRepoId(draft.projectGroupId) : draft.repoId
}

/** Arranges what the thread list holds in the workspace cards' own project tree: the same groups,
 *  order, names and depth. */
export function arrangeThreadListProjects(
  { threads, drafts, workspaces }: ThreadListContent,
  catalog: ThreadListCatalog
): {
  /** Drafts whose project is not listed. */
  unlistedDrafts: StartPageState[]
  noProject: ThreadListContent
  walk: (add: AddHeading) => void
} {
  const { repos, repoMap, projectGroups, projectOrderBy } = catalog
  const threadsByRepo = groupedBy(threads, (thread) => thread.worktree.repoId)
  const draftsByRepo = groupedBy(drafts, draftRepoId)
  const workspacesByRepo = groupedBy(workspaces, (worktree) => worktree.repoId)
  const contentOf = (repoIds: Iterable<string>): ThreadListContent => {
    const ids = [...repoIds]
    return {
      threads: ids.flatMap((id) => threadsByRepo.get(id) ?? []),
      drafts: ids.flatMap((id) => draftsByRepo.get(id) ?? []),
      workspaces: ids.flatMap((id) => workspacesByRepo.get(id) ?? [])
    }
  }
  const projectIndex = buildProjectGroupingIndex(catalog.projectGrouping)
  const repoOrder = getLogicalRepoOrderRankById(repos.map((repo) => repo.id))
  const sections = buildProjectSections({
    items: threads
      .filter((thread) => projectGroupIdFromRepoId(thread.worktree.repoId) === null)
      .map((thread) => ({ thread, lastActivityAt: thread.latestTimestamp })),
    repoIdOf: (item) => item.thread.worktree.repoId,
    repoMap,
    projectIndex,
    placeholderRepoIds: workspacesByRepo.keys(),
    repoOrder,
    projectOrderBy
  })
  /** A project group's own folder workspaces, listed before its projects. */
  const folderContent = (groupId: string) => contentOf([folderWorkspaceRepoId(groupId)])

  const paths = getProjectGroupOccurrencePaths(projectGroups)
  const threadsUnder = new Map<string, SidebarThread[]>()
  const addUnder = (groupId: string | null | undefined, own: readonly SidebarThread[]): void => {
    for (let path = paths.get(groupId ?? ''); path; path = path.parent) {
      threadsUnder.set(path.key, [...(threadsUnder.get(path.key) ?? []), ...own])
    }
  }
  for (const { id } of projectGroups) {
    addUnder(id, folderContent(id).threads)
  }
  for (const [, section] of sections) {
    addUnder(
      section.repo?.projectGroupId,
      section.items.map((item) => item.thread)
    )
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
        hasPendingCreation: () => false,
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
        own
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
            threadsUnder.get(key) ?? []
          )
        },
        projects: (entries, depth) => addProjects(add, entries, depth)
      }
    )
  }

  const listed = new Set([
    ...projectGroups.map(({ id }) => folderWorkspaceRepoId(id)),
    ...sections.flatMap(([, { repoIds }]) => [...repoIds])
  ])
  return {
    unlistedDrafts: drafts.filter((page) => {
      const repoId = draftRepoId(page)
      return repoId !== null && !listed.has(repoId)
    }),
    noProject: {
      threads: threads.filter(({ worktree: { repoId } }) => !listed.has(repoId)),
      drafts: draftsByRepo.get(null) ?? [],
      workspaces: workspaces.filter(isThreadHomeWorktree)
    },
    walk
  }
}
