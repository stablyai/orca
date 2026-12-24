import { projectGroupIdFromRepoId } from '../../../../src/shared/folder-workspaces/folder-workspace-worktree'
import type { ProjectGroup } from '../../../../src/shared/project/groups/project-group-types'
import {
  isSingleWorkspaceProject,
  type ProjectSectionEntry
} from '../../../../src/shared/sidebar-list/sections/project-section-grouping'
import { fullyHiddenProjectGroupIds } from '../../../../src/shared/project/catalog/hidden-projects'
import { getProjectGroupHeaderKey } from '../../../../src/shared/sidebar-list/sections/group-keys'
import { withRepoSectionDisplayLabels } from '../../../../src/shared/sidebar-list/sections/project-section-order'
import { getFolderBoundGroupingRoots } from '../../../../src/shared/sidebar-list/folders/folder-workspace-occurrences'
import { walkProjectGroupTree } from '../../../../src/shared/sidebar-list/sections/project-group-tree'
import { getWorktreeRowIdentity } from '../row-presentation/worktree-host-row-identity'
import type { ProjectSectionCatalog } from './project-section-catalog'
import type {
  Section,
  SectionRepo,
  Worktree,
  WorktreeRowView
} from '../workspace-list/workspace-list-types'

export function isProjectWorkspace(row: Worktree): boolean {
  return !row.isArchived && row.workspaceKind !== 'folder-workspace'
}

type ProjectEntry = [string, ProjectSectionEntry<Worktree, SectionRepo>]

type TreeSection = Pick<Section, 'isProjectGroup' | 'projectGroupDepth' | 'count' | 'hideHeader'>

// Where a section sits in the tree: the groups that hide it and its rows' indent.
export type GroupTreePlacement = {
  ancestorKeys: readonly string[]
  rowView: Pick<WorktreeRowView, 'projectGroupDepth' | 'inFolderScanGroup' | 'inlineProjectName'>
}

export type GroupFolderRows = {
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
  isInHiddenProject: (row: Worktree) => boolean
): GroupFolderRows {
  const listedGroupIds = new Set(projectGroups.map((group) => group.id))
  const groupIdOf = (row: Worktree) => {
    const groupId =
      row.workspaceKind === 'folder-workspace' ? projectGroupIdFromRepoId(row.repoId) : null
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

// The desktop sidebar's group tree, as sections in list order; without groups, its plain project list.
export function planProjectGroupTree<S extends { data: readonly Worktree[] }>(args: {
  entries: readonly ProjectEntry[]
  catalog: Pick<ProjectSectionCatalog, 'projectGroups' | 'projectOrderBy' | 'repoOrder' | 'repos'>
  folderRowsByGroupId: ReadonlyMap<string, Worktree[]>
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
      hiddenGroupIds: fullyHiddenProjectGroupIds(args.catalog.projectGroups, args.catalog.repos),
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
          const [key, project] = entry
          const section = args.projectSection(entry)
          const hideHeader = depth > 0 && isSingleWorkspaceProject(project, section.data)
          // A root project sits in no group, so it lists as it would without groups.
          if (depth > 0) {
            placements.set(key, {
              ancestorKeys: [...groupPath],
              rowView: {
                ...atDepth(depth),
                ...inFolderScanGroup(project.repo?.projectGroupId),
                ...(hideHeader ? { inlineProjectName: project.label } : {})
              }
            })
          }
          sections.push({ ...section, ...atDepth(depth), ...(hideHeader ? { hideHeader } : {}) })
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
