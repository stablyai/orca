import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { getFolderWorkspaceWorktree } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import type { WorktreeGroupBy } from '../../../../../../shared/sidebar-list/row-types'
import { PINNED_GROUP_KEY } from '../../../../../../shared/sidebar-list/sections/group-keys'
import {
  isActiveSidebarWorkspace,
  type ActiveSidebarWorkspace
} from '../../../../../../shared/sidebar-list/selection/active-workspace'
import type { RenderRow } from '../listing/render-row'
import { MAX_PROJECT_GROUP_HEADER_DEPTH } from '../rows/indentation'

export type IndentGuideSegment = {
  key: string
  level: number
  top: number
  bottom: number
  active: boolean
}

export type IndentGuideAncestor = { readonly key: string; readonly level: number }

export type MeasuredIndentGuideRow = { index: number; start: number; end: number }

const EMPTY_ANCESTORS: readonly IndentGuideAncestor[] = []
const EMPTY_ANCESTORS_BY_ROW: readonly (readonly IndentGuideAncestor[])[] = []
const EMPTY_ACTIVE_ANCESTORS: ReadonlySet<string> = new Set()
const EMPTY_SEGMENTS: readonly IndentGuideSegment[] = []

// Why: notices keep their own fixed padding, so a guide would cross their text.
const ROWS_WITHOUT_GUIDES = new Set<RenderRow['type']>([
  'pending-creation',
  'imported-worktrees-card',
  'new-external-worktrees-inbox'
])

function normalizeLevel(depth: number | undefined): number {
  // Why: headers clamp at MAX_PROJECT_GROUP_HEADER_DEPTH, so deeper guides must share that column instead of crossing or stacking at it.
  return Math.min(
    MAX_PROJECT_GROUP_HEADER_DEPTH,
    Math.max(0, Math.floor(typeof depth === 'number' && Number.isFinite(depth) ? depth : 0))
  )
}

function hasAncestorKey(ancestors: readonly IndentGuideAncestor[], key: string): boolean {
  for (let index = 0; index < ancestors.length; index += 1) {
    if (ancestors[index].key === key) {
      return true
    }
  }
  return false
}

/**
 * The headers each row sits under, outermost first; one guide per entry, at its header's depth.
 * Only project grouping is a tree: there every group/project header parents the rows up to the
 * next header at its depth or shallower, while Pinned stays a flat icon-less section.
 */
export function getIndentGuideAncestors(
  rows: readonly RenderRow[],
  groupBy: WorktreeGroupBy
): readonly (readonly IndentGuideAncestor[])[] {
  if (groupBy !== 'repo' || rows.length === 0) {
    return EMPTY_ANCESTORS_BY_ROW
  }
  const result: (readonly IndentGuideAncestor[])[] = []
  let open: readonly IndentGuideAncestor[] = EMPTY_ANCESTORS
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]
    if (row.type === 'host-header') {
      open = EMPTY_ANCESTORS
      result.push(EMPTY_ANCESTORS)
      continue
    }
    if (row.type === 'header') {
      // Why: Pinned dropped its leading icon (#58052) and renders as a flat section label.
      if (row.key === PINNED_GROUP_KEY) {
        open = EMPTY_ANCESTORS
        result.push(EMPTY_ANCESTORS)
        continue
      }
      // Why: filtered host sections can omit a group's parents, so the level comes from the depth.
      const level = normalizeLevel(row.projectGroupDepth)
      let keep = open.length
      while (keep > 0 && open[keep - 1].level >= level) {
        keep -= 1
      }
      const ancestors =
        keep === 0 ? EMPTY_ANCESTORS : keep === open.length ? open : open.slice(0, keep)
      result.push(ancestors)
      const entry: IndentGuideAncestor = { key: `${row.hostId ?? ''}:${row.key}`, level }
      open = ancestors.length === 0 ? [entry] : [...ancestors, entry]
      continue
    }
    result.push(ROWS_WITHOUT_GUIDES.has(row.type) ? EMPTY_ANCESTORS : open)
  }
  return result
}

function isActiveIndentGuideRow(row: RenderRow, active: ActiveSidebarWorkspace): boolean {
  if (row.type === 'item') {
    return isActiveSidebarWorkspace(row.worktree, active)
  }
  if (row.type === 'folder-workspace') {
    return isActiveSidebarWorkspace(getFolderWorkspaceWorktree(row.folderWorkspace), active)
  }
  return false
}

/** Ancestor guide keys above every occurrence of the active workspace (including pinned duplicates). */
export function getActiveIndentGuideKeys(
  rows: readonly RenderRow[],
  ancestorsByIndex: readonly (readonly IndentGuideAncestor[])[],
  activeWorktreeId: string | null,
  activeWorkspaceExecutionHostId: ExecutionHostId | null
): ReadonlySet<string> {
  if (ancestorsByIndex.length === 0 || activeWorktreeId === null) {
    return EMPTY_ACTIVE_ANCESTORS
  }
  const active: ActiveSidebarWorkspace = {
    worktreeId: activeWorktreeId,
    hostId: activeWorkspaceExecutionHostId
  }
  let activeKeys: Set<string> | null = null
  for (let index = 0; index < rows.length; index += 1) {
    if (!isActiveIndentGuideRow(rows[index], active)) {
      continue
    }
    const rowAncestors = ancestorsByIndex[index]
    if (!rowAncestors || rowAncestors.length === 0) {
      continue
    }
    activeKeys ??= new Set<string>()
    for (let ancestorIndex = 0; ancestorIndex < rowAncestors.length; ancestorIndex += 1) {
      activeKeys.add(rowAncestors[ancestorIndex].key)
    }
  }
  return activeKeys ?? EMPTY_ACTIVE_ANCESTORS
}

/** Vertical runs for the measured rows: one per header per unbroken stretch of rows under it. */
export function getIndentGuideSegments(
  ancestorsByIndex: readonly (readonly IndentGuideAncestor[])[],
  measuredRows: readonly MeasuredIndentGuideRow[],
  activeAncestors: ReadonlySet<string>
): readonly IndentGuideSegment[] {
  if (ancestorsByIndex.length === 0 || measuredRows.length === 0) {
    return EMPTY_SEGMENTS
  }
  const segments: IndentGuideSegment[] = []
  const open = new Map<string, IndentGuideSegment>()
  const pushSegment = (segment: IndentGuideSegment): void => {
    if (segment.bottom > segment.top) {
      segments.push(segment)
    }
  }
  const flushOpen = (): void => {
    if (open.size === 0) {
      return
    }
    for (const segment of open.values()) {
      pushSegment(segment)
    }
    open.clear()
  }

  let previousIndex: number | null = null
  let previousAncestors: readonly IndentGuideAncestor[] | null = null

  for (let rowIndex = 0; rowIndex < measuredRows.length; rowIndex += 1) {
    const row = measuredRows[rowIndex]
    if (!Number.isFinite(row.start) || !Number.isFinite(row.end) || row.end < row.start) {
      flushOpen()
      previousIndex = null
      previousAncestors = null
      continue
    }
    const ancestors = ancestorsByIndex[row.index] ?? EMPTY_ANCESTORS
    // Why: a gap in indices means unmeasured rows between; never bridge it.
    const contiguous = previousIndex !== null && row.index === previousIndex + 1

    if (contiguous && ancestors === previousAncestors) {
      for (const segment of open.values()) {
        if (row.end > segment.bottom) {
          segment.bottom = row.end
        }
      }
      previousIndex = row.index
      continue
    }

    if (!contiguous || ancestors.length === 0) {
      flushOpen()
    } else if (open.size > 0) {
      for (const [key, segment] of open) {
        if (!hasAncestorKey(ancestors, key)) {
          pushSegment(segment)
          open.delete(key)
        }
      }
    }

    for (let ancestorIndex = 0; ancestorIndex < ancestors.length; ancestorIndex += 1) {
      const { key, level } = ancestors[ancestorIndex]
      const segment = open.get(key)
      if (segment) {
        if (row.end > segment.bottom) {
          segment.bottom = row.end
        }
      } else {
        open.set(key, {
          key,
          level,
          top: row.start,
          bottom: row.end,
          active: activeAncestors.has(key)
        })
      }
    }
    previousIndex = row.index
    previousAncestors = ancestors
  }

  flushOpen()
  return segments
}
