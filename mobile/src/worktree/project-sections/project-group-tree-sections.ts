import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { getProjectGroupExecutionHostIdForRows } from '#shared/sidebar-list/hosts/host-filtering'
import { sortActivityAt } from '../workspace-list/workspace-list-ordering'
import { projectGroupIdFromRepoId } from '#shared/folder-workspaces/folder-workspace-worktree'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import type { ProjectSectionEntry } from '#shared/sidebar-list/sections/project-section-grouping'
import { fullyHiddenProjectGroupIds } from '#shared/project/catalog/hidden-projects'
import { getProjectGroupHeaderKey } from '#shared/sidebar-list/sections/group-keys'
import { withRepoSectionDisplayLabels } from '#shared/sidebar-list/sections/project-section-order'
import { getFolderBoundGroupingRoots } from '#shared/sidebar-list/folders/folder-workspace-occurrences'
import { walkProjectGroupTree } from '#shared/sidebar-list/sections/project-group-tree'
import { getWorktreeRowIdentity } from '../row-presentation/worktree-host-row-identity'
import type { ProjectSectionCatalog } from './project-section-catalog'
import type {
  Section,
  SectionRepo,
  Worktree,
  WorktreeRowView
} from '../workspace-list/workspace-list-types'

type ProjectEntry = [string, ProjectSectionEntry<Worktree, SectionRepo>]

type TreeSection = Pick<Section, 'isProjectGroup' | 'projectGroupDepth' | 'count'>

// Where a section sits in the tree: the groups that hide it and its rows' indent.
export type GroupTreePlacement = {
  ancestorKeys: readonly string[]
  rowView: Pick<WorktreeRowView, 'projectGroupDepth' | 'inFolderScanGroup'>
}

type GroupFolderRows = {
  /** Each listed group's folder workspaces and the rows nested under them, as its folder lane. */
  folderRowsByGroupId: Map<string, Worktree[]>
  /** The rows nested under them; they still count in their own projects, only their display moves. */
  bound: ReadonlySet<Worktree>
  /** The row a project section files a row under. */
  groupingRootOf: (row: Worktree) => Worktree
  /** The rows that count in their own projects: not the folder workspaces, which belong to none,
   * nor a hidden project's rows in a folder lane, which show only there (#43083). */
  projectRows: Worktree[]
}

// Binds rows to a group's folder lane as the desktop's getSidebarFolderOccurrences does.
export function bindGroupFolderRows(
  rows: readonly Worktree[],
  projectGroups: readonly ProjectGroup[],
  displayRootOf: (row: Worktree) => Worktree,
  childrenByParentIdentity: ReadonlyMap<string, readonly Worktree[]>,
  isInHiddenProject: (row: Worktree) => boolean,
  repoMap: ReadonlyMap<string, SectionRepo>
): GroupFolderRows {
  const listedGroupIds = new Set(projectGroups.map((group) => group.id))
  const groupIdOf = (row: Worktree) => {
    if (row.workspaceKind !== 'folder-workspace') {
      return null
    }
    // Home scopes ids to their computer, so only the catalog can identify the folder's group there.
    const groupId = projectGroupIdFromRepoId(row.repoId) ?? repoMap.get(row.repoId)?.projectGroupId
    return groupId && listedGroupIds.has(groupId) ? groupId : null
  }
  const folderRowsByGroupId = new Map<string, Worktree[]>()
  const folders = new Set<Worktree>()
  const bound = new Set<Worktree>()
  for (const row of rows) {
    const groupId = groupIdOf(displayRootOf(row))
    if (!groupId) {
      continue
    }
    ;(groupIdOf(row) ? folders : bound).add(row)
    const laneRows = folderRowsByGroupId.get(groupId)
    if (laneRows) {
      laneRows.push(row)
    } else {
      folderRowsByGroupId.set(groupId, [row])
    }
  }
  const groupingRoots = getFolderBoundGroupingRoots({
    folderIdentities: [...folders].map(getWorktreeRowIdentity),
    childrenByParentIdentity,
    identityOf: getWorktreeRowIdentity,
    // A hidden row never roots a shown row's project (#43083).
    listed: new Set(rows.filter((row) => !isInHiddenProject(row))),
    bound
  })
  return {
    folderRowsByGroupId,
    bound,
    groupingRootOf: (row) => groupingRoots.get(getWorktreeRowIdentity(row)) ?? displayRootOf(row),
    projectRows: rows.filter(
      (row) => !folders.has(row) && !(bound.has(row) && isInHiddenProject(row))
    )
  }
}

function groupsHiddenWhenEmpty({
  projectGroups,
  repos,
  unlistedHostIds
}: Pick<
  ProjectSectionCatalog,
  'projectGroups' | 'repos' | 'unlistedHostIds'
>): ReadonlySet<string> {
  const hidden = fullyHiddenProjectGroupIds(projectGroups, repos)
  if (!unlistedHostIds?.length) {
    return hidden
  }
  const unlisted = new Set(unlistedHostIds)
  const candidates = new Map(projectGroups.map((group) => [group.id, group]))
  for (const group of projectGroups) {
    if (unlisted.has(getProjectGroupExecutionHostIdForRows(group, LOCAL_EXECUTION_HOST_ID))) {
      continue
    }
    // The tree shares ids across hosts. Keep a listed copy and the ancestors that lead to it.
    let current = candidates.get(group.id)
    while (current) {
      candidates.delete(current.id)
      current = current.parentGroupId ? candidates.get(current.parentGroupId) : undefined
    }
  }
  return new Set([...hidden, ...candidates.keys()])
}

// The desktop sidebar's group tree, as sections in list order; without groups, its plain project list.
export function planProjectGroupTree<S extends object>(args: {
  entries: readonly ProjectEntry[]
  catalog: Pick<
    ProjectSectionCatalog,
    'projectGroups' | 'projectOrderBy' | 'repoOrder' | 'repos' | 'unlistedHostIds'
  >
  folderRowsByGroupId: ReadonlyMap<string, Worktree[]>
  /** Unlisted rows; one whose project has no section ranks its registration's group. */
  activityOnlyItems: readonly Worktree[]
  repoMap: ReadonlyMap<string, SectionRepo>
  /** Whether search or the project filter has narrowed the list. */
  narrowed: boolean
  projectSection: (entry: ProjectEntry) => S
  groupSection: (key: string, title: string, folderRows: readonly Worktree[]) => S
}): { sections: (S & TreeSection)[]; placements: Map<string, GroupTreePlacement> } {
  if (args.catalog.projectGroups.length === 0) {
    return {
      sections: withRepoSectionDisplayLabels(args.entries).map(args.projectSection),
      placements: new Map()
    }
  }
  const folderScanGroupIds = new Set(
    args.catalog.projectGroups
      .filter((group) => group.createdFrom === 'folder-scan')
      .map(({ id }) => id)
  )
  const inFolderScanGroup = (groupId: string | null | undefined) =>
    groupId && folderScanGroupIds.has(groupId) ? { inFolderScanGroup: true } : {}
  const sections: (S & TreeSection)[] = []
  const atDepth = (depth: number) => (depth > 0 ? { projectGroupDepth: depth } : {})
  const placements = new Map<string, GroupTreePlacement>()
  const groupPath: string[] = []
  const activityByGroupId = new Map<string, number>()
  const folderRows = [...args.folderRowsByGroupId].flatMap(([groupId, rows]) =>
    rows
      .filter((row) => row.workspaceKind === 'folder-workspace')
      .map((row) => [groupId, row] as const)
  )
  // A listed project's section already ranks the group it shows in, which can differ from the row's own.
  const rankedBySection = new Set(args.entries.flatMap(([, entry]) => entry.activityItems ?? []))
  const sectionlessRows = args.activityOnlyItems
    .filter((row) => !rankedBySection.has(row))
    .map((row) => [args.repoMap.get(row.repoId)?.projectGroupId, row] as const)
  for (const [groupId, row] of [...folderRows, ...sectionlessRows]) {
    if (groupId) {
      activityByGroupId.set(
        groupId,
        Math.max(activityByGroupId.get(groupId) ?? 0, sortActivityAt(row))
      )
    }
  }
  walkProjectGroupTree(
    {
      entries: args.entries,
      projectGroups: args.catalog.projectGroups,
      folderCountByGroupId: new Map(
        [...args.folderRowsByGroupId].map(([groupId, rows]) => [
          groupId,
          rows.filter((row) => row.workspaceKind === 'folder-workspace').length
        ])
      ),
      hideEmptyGroups: args.narrowed,
      hiddenGroupIds: groupsHiddenWhenEmpty(args.catalog),
      // Same Recent ranking as the desktop: a group's own sessions count as its activity.
      folderActivityByGroupId: activityByGroupId,
      projectOrderBy: args.catalog.projectOrderBy,
      repoOrder: args.catalog.repoOrder
    },
    {
      group: (group, depth, count) => {
        groupPath.length = depth
        const key = getProjectGroupHeaderKey(group.id)
        placements.set(key, {
          ancestorKeys: [...groupPath],
          rowView: { projectGroupDepth: depth + 1, ...inFolderScanGroup(group.id) }
        })
        groupPath.push(key)
        const rows = args.folderRowsByGroupId.get(group.id) ?? []
        sections.push({
          ...args.groupSection(key, group.name, rows),
          isProjectGroup: true,
          count,
          ...atDepth(depth)
        })
        return true
      },
      projects: (entries, depth) => {
        groupPath.length = depth
        for (const entry of entries) {
          // A root project sits in no group, so it lists as it would without groups.
          if (depth > 0) {
            placements.set(entry[0], {
              ancestorKeys: [...groupPath],
              rowView: { ...atDepth(depth), ...inFolderScanGroup(entry[1].repo?.projectGroupId) }
            })
          }
          sections.push({ ...args.projectSection(entry), ...atDepth(depth) })
        }
      }
    }
  )
  return { sections, placements }
}

/** The section as listed under its groups; null while a group above it is collapsed. */
export function placeInProjectGroupTree(
  section: Section,
  placement: GroupTreePlacement | undefined,
  collapsed: ReadonlySet<string>
): Section | null {
  if (!placement) {
    return section
  }
  if (placement.ancestorKeys.some((key) => collapsed.has(key))) {
    return null
  }
  return {
    ...section,
    data: section.data.map((item) => ({ ...item, view: { ...item.view, ...placement.rowView } }))
  }
}
