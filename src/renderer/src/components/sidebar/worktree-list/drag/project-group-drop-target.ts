import type { RenderRow } from '../listing/render-row'
import { createVirtualRowStartLookup } from './sidebar-header-drag-geometry'

export type ProjectGroupDrop =
  | { kind: 'reorder' }
  | { kind: 'into-group'; groupId: string; onHeader: boolean }
  | { kind: 'to-root' }
  | { kind: 'none' }

export type SidebarRowHit = {
  index: number
  top: number
  height: number
  /** The visible header inside the row; the row also spans the spacer above a group header. */
  headerTop: number
  headerBottom: number
}

function getSidebarRowHit(
  element: HTMLElement,
  index: number,
  top: number,
  rect: DOMRect
): SidebarRowHit {
  const header = element.querySelector<HTMLElement>('[data-project-group-header-id]')
  if (!header) {
    return { index, top, height: rect.height, headerTop: top, headerBottom: top + rect.height }
  }
  const headerRect = header.getBoundingClientRect()
  const headerTop = top + headerRect.top - rect.top
  return { index, top, height: rect.height, headerTop, headerBottom: headerTop + headerRect.height }
}

// Header edges keep the top-level slot beside a sibling group; the rest of its section means "into".
const REORDER_EDGE_PX = 6
// Matches the header drop line's gap below a section end.
const TOP_LEVEL_INDICATOR_GAP_PX = 4

function getProjectGroupHeaderId(row: RenderRow | undefined): string | undefined {
  return row?.type === 'header' && !row.repo ? (row.projectGroup?.id ?? undefined) : undefined
}

/** For each render row, the project groups enclosing it, outermost first; a group header lists itself. */
export function getProjectGroupAncestorsByRowIndex(rows: readonly RenderRow[]): string[][] {
  const stack: { groupId: string; depth: number }[] = []
  return rows.map((row) => {
    if (row.type === 'host-header' || (row.type === 'header' && !row.repo && !row.projectGroup)) {
      stack.length = 0
    } else if (row.type === 'header') {
      const depth = row.projectGroupDepth ?? 0
      while ((stack.at(-1)?.depth ?? -1) >= depth) {
        stack.pop()
      }
      const groupId = getProjectGroupHeaderId(row)
      if (groupId) {
        stack.push({ groupId, depth })
      }
    }
    return stack.map((entry) => entry.groupId)
  })
}

/** For each render row, the host section it sits in; undefined when the list has no host sections. */
export function getHostSectionIdByRowIndex(rows: readonly RenderRow[]): (string | undefined)[] {
  let hostId: string | undefined
  return rows.map((row) => {
    if (row.type === 'host-header') {
      hostId = row.hostId
    }
    return hostId
  })
}

/** Where a dragged header starts: its innermost group and, in a host-split list, its host section. */
export function getProjectGroupDragSource(
  ancestorsByRowIndex: readonly (readonly string[])[],
  hostIdByRowIndex: readonly (string | undefined)[],
  rowIndex: number
): { sourceGroupId: string | null; sourceHostId?: string } {
  return {
    sourceGroupId: ancestorsByRowIndex[rowIndex]?.at(-1) ?? null,
    sourceHostId: hostIdByRowIndex[rowIndex]
  }
}

/** The mounted row under a scroll-content Y; the row under the pointer is always rendered. */
export function findSidebarRowAtContentY(
  container: HTMLElement,
  localY: number
): SidebarRowHit | null {
  const containerRect = container.getBoundingClientRect()
  // Why: a pinned header covers the rows scrolling beneath it, so its rendered bounds win.
  for (const element of container.querySelectorAll<HTMLElement>(
    '[data-worktree-sticky-header-active][data-index]'
  )) {
    const index = Number(element.dataset.index)
    const rect = element.getBoundingClientRect()
    const top = rect.top - containerRect.top + container.scrollTop
    if (Number.isFinite(index) && localY >= top && localY < top + rect.height) {
      return getSidebarRowHit(element, index, top, rect)
    }
  }
  let best: { element: HTMLElement; index: number; top: number; rect: DOMRect } | null = null
  for (const element of container.querySelectorAll<HTMLElement>(
    '[data-worktree-virtual-row][data-index]'
  )) {
    const index = Number(element.dataset.index)
    const rect = element.getBoundingClientRect()
    const start = Number(element.dataset.worktreeVirtualRowStart)
    const top = Number.isFinite(start) ? start : rect.top - containerRect.top + container.scrollTop
    if (!Number.isFinite(index) || top > localY || (best && best.top > top)) {
      continue
    }
    best = { element, index, top, rect }
  }
  return best ? getSidebarRowHit(best.element, best.index, best.top, best.rect) : null
}

export function resolveProjectGroupDrop(args: {
  localY: number
  hit: SidebarRowHit | null
  rows: readonly RenderRow[]
  ancestorsByRowIndex: readonly (readonly string[])[]
  hostIdByRowIndex: readonly (string | undefined)[]
  /** Group the dragged item sits in now; null at the top level. */
  sourceGroupId: string | null
  sourceHostId: string | undefined
  /** Top-level groups in the dragged item's host section. */
  reorderSiblingGroupIds: ReadonlySet<string>
  canDropInto: (groupId: string) => boolean
}): ProjectGroupDrop {
  const { hit } = args
  if (!hit) {
    return { kind: 'none' }
  }
  // Why: the top level is where a root item reorders and where a grouped one is ungrouped to.
  const rootDrop = (): ProjectGroupDrop =>
    args.sourceGroupId === null ? { kind: 'reorder' } : { kind: 'to-root' }
  // A project stays in its own host section, so another section's groups and top level are no target;
  // a root project keeps the reorder it had there before groups took drops.
  if (args.hostIdByRowIndex[hit.index] !== args.sourceHostId) {
    return args.sourceGroupId === null ? { kind: 'reorder' } : { kind: 'none' }
  }
  const groupId = args.ancestorsByRowIndex[hit.index]?.at(-1)
  // Below the last row is the end of the top level, even when the list ends inside a group.
  if (!groupId || (hit.index === args.rows.length - 1 && args.localY >= hit.top + hit.height)) {
    return rootDrop()
  }
  const onHeader = getProjectGroupHeaderId(args.rows[hit.index]) === groupId
  // A top-level group header's edges are the top-level slots beside that group.
  if (onHeader && args.reorderSiblingGroupIds.has(groupId)) {
    const isCollapsed = !args.ancestorsByRowIndex[hit.index + 1]?.includes(groupId)
    if (
      args.localY < hit.headerTop + REORDER_EDGE_PX ||
      (isCollapsed && args.localY >= hit.headerBottom - REORDER_EDGE_PX)
    ) {
      return rootDrop()
    }
  }
  if (groupId === args.sourceGroupId) {
    return { kind: 'reorder' }
  }
  return args.canDropInto(groupId) ? { kind: 'into-group', groupId, onHeader } : { kind: 'none' }
}

export type SidebarDropRegion = { top: number; bottom: number }

/** Render row of the header of the group occurrence around a row; a group drawn per host has one each. */
export function getProjectGroupHeaderRowIndex(
  ancestorsByRowIndex: readonly (readonly string[])[],
  rowIndex: number,
  groupId: string
): number {
  let headerIndex = rowIndex
  while (headerIndex > 0 && ancestorsByRowIndex[headerIndex - 1]?.includes(groupId)) {
    headerIndex -= 1
  }
  return headerIndex
}

/** Scroll-content span of a group occurrence, from its visible header to its last row. */
export function measureProjectGroupDropRegion(
  container: HTMLElement,
  ancestorsByRowIndex: readonly (readonly string[])[],
  headerIndex: number,
  groupId: string
): SidebarDropRegion | null {
  let endIndex = headerIndex + 1
  while (ancestorsByRowIndex[endIndex]?.includes(groupId)) {
    endIndex += 1
  }
  const getRowStart = createVirtualRowStartLookup(container)
  const headerRow = container.querySelector<HTMLElement>(
    `[data-worktree-virtual-row][data-index="${headerIndex}"]`
  )
  const header = headerRow?.querySelector<HTMLElement>('[data-project-group-header-id]')
  const headerRowStart = Number(headerRow?.dataset.worktreeVirtualRowStart)
  // Why: start below the spacer above the header; a header scrolled out of the window starts above it.
  const top =
    headerRow && header && Number.isFinite(headerRowStart)
      ? headerRowStart + header.getBoundingClientRect().top - headerRow.getBoundingClientRect().top
      : getRowStart(headerIndex)
  const bottom = getRowStart(endIndex)
  return top === undefined || bottom === undefined || bottom <= top ? null : { top, bottom }
}

/**
 * Where an ungrouped project lands when the top level has no slot to pick ("recent" order): among the
 * section's loose projects, which follow its groups, or just after the groups when there are none.
 */
export function measureTopLevelDropFeedback(
  container: HTMLElement,
  rows: readonly RenderRow[],
  ancestorsByRowIndex: readonly (readonly string[])[],
  hostIdByRowIndex: readonly (string | undefined)[],
  hostId: string | undefined
): { region: SidebarDropRegion | null; indicatorY: number | null } {
  let sectionEnd = Math.max(0, hostIdByRowIndex.indexOf(hostId))
  let looseStart = -1
  while (sectionEnd < rows.length && hostIdByRowIndex[sectionEnd] === hostId) {
    const row = rows[sectionEnd]
    const isLooseProject =
      row?.type === 'header' && row.repo && !ancestorsByRowIndex[sectionEnd]?.length
    if (looseStart === -1 && isLooseProject) {
      looseStart = sectionEnd
    }
    sectionEnd += 1
  }
  const getRowStart = createVirtualRowStartLookup(container)
  const end = getRowStart(sectionEnd)
  if (looseStart === -1) {
    return { region: null, indicatorY: end === undefined ? null : end + TOP_LEVEL_INDICATOR_GAP_PX }
  }
  const start = getRowStart(looseStart)
  return {
    region: start === undefined || end === undefined ? null : { top: start, bottom: end },
    indicatorY: null
  }
}

/** The top-level reorder keys of one host section, or of the whole list when it has no host sections. */
export function getRootProjectHeaderKeysForHost(
  keys: readonly string[] | undefined,
  hostId: string | undefined
): readonly string[] | undefined {
  if (!keys) {
    return undefined
  }
  if (!keys.some((key) => key.startsWith('host:'))) {
    return keys
  }
  const start = hostId === undefined ? -1 : keys.indexOf(`host:${hostId}`)
  if (start === -1) {
    return undefined
  }
  const end = keys.findIndex((key, index) => index > start && key.startsWith('host:'))
  return keys.slice(start + 1, end === -1 ? keys.length : end)
}

/**
 * Root order keys and slot that place a just-ungrouped entry at sidebarDropIndex of rootKeys,
 * which do not yet list it. The order commit ignores slots beside the dragged key, so put the
 * key on the side away from the slot.
 */
export function getRootOrderDropForUngroupedEntry(args: {
  rootKeys: readonly string[]
  draggedKey: string
  sidebarDropIndex: number
}): { visibleKeys: string[]; dropIndex: number } | null {
  const rootKeys = args.rootKeys.filter((key) => key !== args.draggedKey)
  if (rootKeys.length === 0) {
    return null
  }
  const slot = Math.max(0, Math.min(rootKeys.length, args.sidebarDropIndex))
  return slot === 0
    ? { visibleKeys: [...rootKeys, args.draggedKey], dropIndex: 0 }
    : { visibleKeys: [args.draggedKey, ...rootKeys], dropIndex: slot + 1 }
}
