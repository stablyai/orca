import {
  LOCAL_EXECUTION_HOST_ID,
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '../../../../../../shared/sidebar-list/hosts/folder-workspace-host-id'
import { getFolderLaneSectionKey } from '../../../../../../shared/sidebar-list/folders/folder-workspace-occurrences'
import { scopeHostSectionCollapse } from '../../../../../../shared/sidebar-list/hosts/host-section-collapse'
import {
  addHostSectionRows,
  type HostSectionRow
} from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import type { Row, WorktreeGroupBy } from '../../../../../../shared/sidebar-list/row-types'
import { isPinnedWorktreeRow, isWorkspaceItemRow, type WorkspaceItemRow } from './renderable-rows'

export type ProjectHostGroupMeta = {
  hostId: ExecutionHostId
  hostLabel: string
  isLocal: boolean
  isFirst: boolean
  isLast: boolean
}

type HostOptionLike = {
  readonly id: ExecutionHostId
  readonly label: string
}

function getWorkspaceRowHostId(
  row: WorkspaceItemRow,
  defaultHostId: ExecutionHostId
): ExecutionHostId {
  return row.type === 'item'
    ? getWorktreeExecutionHostId(row.worktree, row.repo, defaultHostId)
    : getFolderWorkspaceHostId(row.folderWorkspace, row.projectGroup, defaultHostId)
}

function getWorkspaceRowSectionKey(row: WorkspaceItemRow): string {
  return row.type === 'item' ? row.sectionKey : getFolderLaneSectionKey(row.projectGroup.id)
}

function isGroupableProjectWorkspace(row: HostSectionRow | undefined): row is WorkspaceItemRow {
  return row !== undefined && isWorkspaceItemRow(row) && !isPinnedWorktreeRow(row)
}

function splitAtomicLineageUnits(rows: readonly WorkspaceItemRow[]): WorkspaceItemRow[][] {
  const units: WorkspaceItemRow[][] = []
  let index = 0
  while (index < rows.length) {
    const root = rows[index]
    const unit: WorkspaceItemRow[] = [root]
    index += 1
    while (index < rows.length && rows[index].depth > root.depth) {
      unit.push(rows[index])
      index += 1
    }
    units.push(unit)
  }
  return units
}

function isMainWorktreeUnit(unit: readonly WorkspaceItemRow[]): boolean {
  const root = unit[0]
  return root.type === 'item' && root.worktree.isMainWorktree === true
}

export function buildGroupedHostSectionRows(
  args: Parameters<typeof addHostSectionRows>[0] & {
    rows: readonly Row[]
    hostScopedGroups: boolean
    collapsedGroups: ReadonlySet<string>
    groupBy: WorktreeGroupBy
  }
): HostSectionRow[] {
  const sectioned = addHostSectionRows(args)
  const scoped = args.hostScopedGroups
    ? scopeHostSectionCollapse({
        rows: sectioned,
        plannedRows: args.rows,
        collapsedGroups: args.collapsedGroups,
        defaultHostId: args.defaultHostId
      })
    : sectioned
  return groupProjectRowsByHost(scoped, args.defaultHostId, args.groupBy)
}

/**
 * Within each project section, group workspaces by host (`local` first, then remote hosts in order)
 * and place the primary (`home`) worktree first inside each host group.
 */
export function groupProjectRowsByHost(
  rows: HostSectionRow[],
  defaultHostId: ExecutionHostId,
  groupBy: WorktreeGroupBy
): HostSectionRow[] {
  if (groupBy !== 'repo' || rows.length === 0) {
    return rows
  }
  const output: HostSectionRow[] = []
  let index = 0
  while (index < rows.length) {
    const row = rows[index]
    if (!isGroupableProjectWorkspace(row)) {
      output.push(row)
      index += 1
      continue
    }
    const sectionKey = getWorkspaceRowSectionKey(row)
    const groupDepth = row.groupDepth
    const slice: WorkspaceItemRow[] = [row]
    index += 1
    while (index < rows.length) {
      const candidate = rows[index]
      if (
        !isGroupableProjectWorkspace(candidate) ||
        getWorkspaceRowSectionKey(candidate) !== sectionKey ||
        candidate.groupDepth !== groupDepth
      ) {
        break
      }
      slice.push(candidate)
      index += 1
    }

    const units = splitAtomicLineageUnits(slice)
    const buckets = new Map<ExecutionHostId, WorkspaceItemRow[][]>()
    for (const unit of units) {
      const hostId = getWorkspaceRowHostId(unit[0], defaultHostId)
      const list = buckets.get(hostId)
      if (list) {
        list.push(unit)
      } else {
        buckets.set(hostId, [unit])
      }
    }

    const orderedHostIds: ExecutionHostId[] = []
    if (buckets.has(LOCAL_EXECUTION_HOST_ID)) {
      orderedHostIds.push(LOCAL_EXECUTION_HOST_ID)
    }
    for (const hostId of buckets.keys()) {
      if (hostId !== LOCAL_EXECUTION_HOST_ID) {
        orderedHostIds.push(hostId)
      }
    }

    for (const hostId of orderedHostIds) {
      const bucketUnits = buckets.get(hostId)!
      const mainUnits: WorkspaceItemRow[][] = []
      const otherUnits: WorkspaceItemRow[][] = []
      for (const unit of bucketUnits) {
        if (isMainWorktreeUnit(unit)) {
          mainUnits.push(unit)
        } else {
          otherUnits.push(unit)
        }
      }
      for (const unit of mainUnits) {
        output.push(...unit)
      }
      for (const unit of otherUnits) {
        output.push(...unit)
      }
    }
  }
  return output
}

function resolveHostBoxLabel(
  row: WorkspaceItemRow,
  hostId: ExecutionHostId,
  hostLabelById: ReadonlyMap<ExecutionHostId, string>
): string {
  if (hostId === LOCAL_EXECUTION_HOST_ID) {
    return 'local'
  }
  const fromRow = row.hostContextLabel?.trim()
  if (fromRow) {
    return fromRow
  }
  const fromOptions = hostLabelById.get(hostId)?.trim()
  if (fromOptions) {
    return fromOptions
  }
  return hostId.replace(/^(?:ssh|runtime):/, '')
}

/** Precomputes rounded host-box boundaries for each virtual row in project-grouped mode. */
export function buildProjectHostGroupMeta(
  rows: readonly HostSectionRow[],
  groupBy: WorktreeGroupBy,
  defaultHostId: ExecutionHostId,
  hostOptions: readonly HostOptionLike[]
): readonly (ProjectHostGroupMeta | null)[] {
  if (groupBy !== 'repo' || rows.length === 0) {
    return rows.map(() => null)
  }
  const hostLabelById = new Map<ExecutionHostId, string>()
  for (const option of hostOptions) {
    hostLabelById.set(option.id, option.label)
  }

  const hostIds: (ExecutionHostId | null)[] = []
  const hostLabels: (string | null)[] = []
  const sectionKeys: (string | null)[] = []
  const groupDepths: (number | null)[] = []
  let activeRootHostId: ExecutionHostId | null = null
  let activeRootHostLabel: string | null = null
  let activeRootSectionKey: string | null = null
  let activeRootGroupDepth: number | null = null

  for (const row of rows) {
    if (!isGroupableProjectWorkspace(row)) {
      hostIds.push(null)
      hostLabels.push(null)
      sectionKeys.push(null)
      groupDepths.push(null)
      activeRootHostId = null
      activeRootHostLabel = null
      activeRootSectionKey = null
      activeRootGroupDepth = null
      continue
    }
    const sectionKey = getWorkspaceRowSectionKey(row)
    const groupDepth = row.groupDepth
    // Keep cross-host lineage descendants inside their lineage root's host box so tree guides stay unbroken.
    const inheritRootHost =
      row.depth > 0 &&
      activeRootHostId !== null &&
      activeRootSectionKey === sectionKey &&
      activeRootGroupDepth === groupDepth
    const hostId = inheritRootHost ? activeRootHostId! : getWorkspaceRowHostId(row, defaultHostId)
    const hostLabel = inheritRootHost
      ? activeRootHostLabel!
      : resolveHostBoxLabel(row, hostId, hostLabelById)
    if (!inheritRootHost) {
      activeRootHostId = hostId
      activeRootHostLabel = hostLabel
      activeRootSectionKey = sectionKey
      activeRootGroupDepth = groupDepth
    }
    hostIds.push(hostId)
    hostLabels.push(hostLabel)
    sectionKeys.push(sectionKey)
    groupDepths.push(groupDepth)
  }

  return rows.map((row, index) => {
    const hostId = hostIds[index]
    if (!hostId || !isGroupableProjectWorkspace(row)) {
      return null
    }
    const sectionKey = sectionKeys[index]
    const groupDepth = groupDepths[index]
    const samePrev =
      index > 0 &&
      hostIds[index - 1] === hostId &&
      sectionKeys[index - 1] === sectionKey &&
      groupDepths[index - 1] === groupDepth
    const sameNext =
      index + 1 < rows.length &&
      hostIds[index + 1] === hostId &&
      sectionKeys[index + 1] === sectionKey &&
      groupDepths[index + 1] === groupDepth
    return {
      hostId,
      hostLabel: hostLabels[index]!,
      isLocal: hostId === LOCAL_EXECUTION_HOST_ID,
      isFirst: !samePrev,
      isLast: !sameNext
    }
  })
}
