import {
  getRepoExecutionHostIdOrDefault,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { getProjectGroupExecutionHostIdForRows } from '../../../../../../shared/sidebar-list/hosts/host-filtering'
import { getFolderWorkspaceHostId } from '../../../../../../shared/sidebar-list/hosts/folder-workspace-host-id'
import { createProjectGroupHostLookup } from '../../../../../../shared/sidebar-list/hosts/project-group-host-ids'
import {
  getProjectGroupHeaderKey,
  PROJECTS_SECTION_GROUP_KEY
} from '../../../../../../shared/sidebar-list/sections/group-keys'
import type { ProjectGroupingModel } from '../../../../../../shared/sidebar-list/sections/project-section-grouping'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type { RenderRow } from '../listing/render-row'

function getProjectIdFromHeaderRowKey(rowKey: string): string | null {
  if (!rowKey.startsWith('project:')) {
    return null
  }
  const withoutPrefix = rowKey.slice('project:'.length)
  const setupSeparator = withoutPrefix.indexOf('::setup:')
  return setupSeparator === -1 ? withoutPrefix : withoutPrefix.slice(0, setupSeparator)
}

export function getRepoIdsFromHeaderRowKey(
  rowKey: string,
  repoMap: Map<string, Repo>,
  projectGrouping?: ProjectGroupingModel
): string[] {
  if (rowKey.startsWith('repo:')) {
    return [rowKey.slice('repo:'.length)]
  }
  const setupMarker = '::setup:'
  const setupIndex = rowKey.indexOf(setupMarker)
  if (rowKey.startsWith('project:') && setupIndex !== -1) {
    return [rowKey.slice(setupIndex + setupMarker.length)]
  }
  const projectId = getProjectIdFromHeaderRowKey(rowKey)
  if (!projectId) {
    return []
  }
  const repoIds = new Set<string>()
  for (const setup of projectGrouping?.projectHostSetups ?? []) {
    if (setup.projectId === projectId && repoMap.has(setup.repoId)) {
      repoIds.add(setup.repoId)
    }
  }
  const project = projectGrouping?.projects.find((candidate) => candidate.id === projectId)
  for (const repoId of project?.sourceRepoIds ?? []) {
    if (repoMap.has(repoId)) {
      repoIds.add(repoId)
    }
  }
  return [...repoIds]
}

function getProjectGroupAncestorKeys(
  projectGroupId: string | null | undefined,
  projectGroups: readonly ProjectGroup[]
): string[] {
  const groupsById = new Map(projectGroups.map((group) => [group.id, group]))
  const keys: string[] = []
  const seen = new Set<string>()
  let currentGroupId = projectGroupId ?? null
  while (currentGroupId && !seen.has(currentGroupId)) {
    const group = groupsById.get(currentGroupId)
    if (!group) {
      break
    }
    seen.add(currentGroupId)
    keys.unshift(getProjectGroupHeaderKey(group.id))
    currentGroupId = group.parentGroupId
  }
  return keys
}

export function getSidebarRowRevealAncestorKeys(args: {
  rowKey: string
  repoMap: Map<string, Repo>
  projectGroups: readonly ProjectGroup[]
  projectGrouping?: ProjectGroupingModel
}): string[] {
  if (args.rowKey.startsWith('project-group:')) {
    const groupId = args.rowKey.slice('project-group:'.length)
    // Why the last copy: same-id host copies render as that one (getDistinctProjectGroups).
    const group = args.projectGroups.findLast((candidate) => candidate.id === groupId)
    return getProjectGroupAncestorKeys(group?.parentGroupId, args.projectGroups)
  }
  const keys = new Set<string>()
  for (const repoId of getRepoIdsFromHeaderRowKey(
    args.rowKey,
    args.repoMap,
    args.projectGrouping
  )) {
    const repo = args.repoMap.get(repoId)
    for (const key of getProjectGroupAncestorKeys(repo?.projectGroupId, args.projectGroups)) {
      keys.add(key)
    }
  }
  return [...keys]
}

/** The hosts whose section can draw this header; an empty group draws under its own host. */
export function getHeaderRowTargetHostIds(args: {
  rowKey: string
  repoMap: Map<string, Repo>
  folderWorkspaces: readonly FolderWorkspace[]
  projectGroups: readonly ProjectGroup[]
  projectGrouping?: ProjectGroupingModel
  defaultHostId: ExecutionHostId
}): Set<ExecutionHostId> {
  if (!args.rowKey.startsWith('project-group:')) {
    return new Set(
      getRepoIdsFromHeaderRowKey(args.rowKey, args.repoMap, args.projectGrouping).map((repoId) =>
        getRepoExecutionHostIdOrDefault(args.repoMap.get(repoId), args.defaultHostId)
      )
    )
  }
  const groupId = args.rowKey.slice('project-group:'.length)
  const findGroup = (id: string): ProjectGroup | undefined =>
    args.projectGroups.findLast((candidate) => candidate.id === id)
  const hostIds = new Set(
    createProjectGroupHostLookup(
      [...args.repoMap.values()],
      args.projectGroups,
      args.defaultHostId
    )(groupId)
  )
  for (const folderWorkspace of selectFolderWorkspaces(args)) {
    const folderGroupId = folderWorkspace.projectGroupId
    const folderGroup = findGroup(folderGroupId)
    if (
      folderGroup &&
      getProjectGroupAncestorKeys(folderGroupId, args.projectGroups).includes(args.rowKey)
    ) {
      hostIds.add(getFolderWorkspaceHostId(folderWorkspace, folderGroup, args.defaultHostId))
    }
  }
  const group = findGroup(groupId)
  if (hostIds.size === 0 && group) {
    hostIds.add(getProjectGroupExecutionHostIdForRows(group, args.defaultHostId))
  }
  return hostIds
}

/** A found row lives in the Projects list, so a folded Projects section is its outermost collapsed
 * ancestor: unfold it the same way, and let the reveal rerun with real geometry. True when it toggled. */
export function unfoldProjectsSectionForReveal(args: {
  collapsedGroups: ReadonlySet<string>
  toggleGroup: (key: string) => void
}): boolean {
  if (!args.collapsedGroups.has(PROJECTS_SECTION_GROUP_KEY)) {
    return false
  }
  args.toggleGroup(PROJECTS_SECTION_GROUP_KEY)
  return true
}

/** A folded host section hides its header copies, so the reveal opens the target host's section
 * that holds the requested header before it touches another host's folds. True when it toggled. */
export function unfoldTargetHostSection(
  args: {
    renderRows: readonly RenderRow[]
    collapsedGroups: ReadonlySet<string>
    toggleGroup: (key: string) => void
  },
  rowKey: string,
  targetHostIds: ReadonlySet<ExecutionHostId>
): boolean {
  for (const row of args.renderRows) {
    if (
      row.type === 'host-header' &&
      targetHostIds.has(row.hostId) &&
      row.collapsedHeaderKeys?.includes(rowKey) &&
      args.collapsedGroups.has(row.key)
    ) {
      args.toggleGroup(row.key)
      return true
    }
  }
  return false
}
