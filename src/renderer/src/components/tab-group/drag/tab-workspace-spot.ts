import { resolvePaneColumnEdgeZone } from './tab-drop-zone'
import { compareTabRows, hasWrappedTabRows } from '../../tab-bar/strip/tab-strip-rows'
import { resolveGroupTabFromVisibleId } from '../workspace-model/tab-group-visible-id'
import { opensHere } from './workspace-hold-preview'
import { isBotChatTab } from '@/lib/bots/workspaces/bot-workspace'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { useAppStore } from '@/store/index'
import { parseExactHostId } from '#shared/window-ownership/window-claim-codec'
import type { WindowWorkspaceRef } from '#shared/window-ownership/window-claims'
import type { TabWorkspaceSpot } from '#shared/window-ownership/window-ownership-contracts'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '#shared/worktree/host-qualified-identity'

type Box = { left: number; top: number; width: number; height: number }

export type HoveredTabSpot = {
  readonly kind: 'row' | 'insertion' | 'area'
  readonly rect: Box
  /** Null for a workspace that can't take the tab: it is on another host. */
  readonly spot: TabWorkspaceSpot | null
}

/** A workspace card, or a row of the Threads lists, which stands for its thread's workspace. */
const ROW =
  '[data-worktree-sidebar] [role="option"][data-worktree-host-identity], [data-thread-workspace-identity]'
const STRIP = '[data-tab-group-strip-id][data-worktree-id]'
const SURFACE = '[data-workspace-surface-id]'
const WORKBENCH = '[data-terminal-workbench-container]'
const BODY = '[data-tab-group-body-id][data-worktree-id]'

function hostOf(workspaceKey: string, named?: string) {
  return (
    parseExactHostId(named) ??
    getResolvedExecutionHostIdForWorktree(useAppStore.getState(), workspaceKey)
  )
}

/** Null over the tab's own workspace, which its strip and panes handle themselves. */
function hoveredIn(
  workspaceKey: string,
  namedHost: string | undefined,
  from: WindowWorkspaceRef,
  place: (workspace: WindowWorkspaceRef) => HoveredTabSpot
): HoveredTabSpot | null {
  const hostId = hostOf(workspaceKey, namedHost)
  if (!hostId || (workspaceKey === from.workspaceKey && hostId === from.hostId)) {
    return null
  }
  const hovered = place({ hostId, workspaceKey })
  return hostId === from.hostId ? hovered : { ...hovered, spot: null }
}

const identityOfRow = (row: HTMLElement): string =>
  row.dataset.threadWorkspaceIdentity ?? row.dataset.worktreeHostIdentity!

/** The workspace whose sidebar row is under the pointer, if a tab from `from` may go there. */
function workspaceOfRow(row: HTMLElement, from: WindowWorkspaceRef): WindowWorkspaceRef | null {
  const identity = identityOfRow(row)
  const workspaceKey = getWorktreeIdFromHostIdentity(identity)
  const hostId = hostOf(workspaceKey, getExecutionHostIdFromWorktreeHostIdentity(identity))
  return hostId === from.hostId ? { hostId, workspaceKey } : null
}

export function rowWorkspaceAt(
  x: number,
  y: number,
  from: WindowWorkspaceRef
): WindowWorkspaceRef | null {
  const row = document.elementFromPoint(x, y)?.closest<HTMLElement>(ROW)
  return row ? workspaceOfRow(row, from) : null
}

/** A workspace with nothing open has no strip or panes; its whole area takes the tab. */
function shownWorkspaceAt(hit: Element | null, from: WindowWorkspaceRef): HoveredTabSpot | null {
  const bench = hit?.closest<HTMLElement>(WORKBENCH)
  const { activeWorktreeId, activeWorkspaceExecutionHostId } = useAppStore.getState()
  if (!bench || !activeWorktreeId) {
    return null
  }
  const { left, top, width, height } = bench.getBoundingClientRect()
  return hoveredIn(
    activeWorktreeId,
    activeWorkspaceExecutionHostId ?? undefined,
    from,
    (workspace) => ({ kind: 'area', rect: { left, top, width, height }, spot: workspace })
  )
}

function insertionIn(
  strip: HTMLElement,
  point: { x: number; y: number },
  workspace: WindowWorkspaceRef
): HoveredTabSpot {
  const state = useAppStore.getState()
  const groupId = strip.dataset.tabGroupStripId!
  const tabs = (state.unifiedTabsByWorktree[workspace.workspaceKey] ?? []).filter(
    (tab) => tab.groupId === groupId
  )
  const bounds = strip.getBoundingClientRect()
  let after: string | null = null
  let left = bounds.left
  let row: DOMRect | null = null
  const labels = [...strip.querySelectorAll<HTMLElement>('[data-tab-id]')]
  const rowOf = hasWrappedTabRows(strip) ? compareTabRows(labels, point.y) : null
  for (const label of labels) {
    const rect = label.getBoundingClientRect()
    const tab =
      rect.width > 0 ? resolveGroupTabFromVisibleId(tabs, label.dataset.tabId ?? '') : null
    if (!tab) {
      continue
    }
    const rowOffset = rowOf?.(rect) ?? 0
    const passed = rowOffset < 0 || (rowOffset === 0 && point.x > rect.left + rect.width / 2)
    // Pinned tabs and a bot's Home stay in front.
    if (passed || tab.isPinned || isBotChatTab(tab, state)) {
      after = tab.id
      left = rect.right
      row = rect
    } else if (rowOf && rowOffset === 0 && row?.top !== rect.top) {
      // The pointer is before this row's first tab, so mark it there and not at the end of the row above.
      left = rect.left
      row = rect
    }
  }
  const { top, height } = (rowOf && row) || bounds
  return {
    kind: 'insertion',
    rect: {
      left: Math.min(bounds.right - 2, Math.max(bounds.left, left)),
      top,
      width: 2,
      height
    },
    spot: { ...workspace, groupId, afterTabId: after }
  }
}

function areaIn(
  body: HTMLElement,
  point: { x: number; y: number },
  workspace: WindowWorkspaceRef
): HoveredTabSpot {
  const groupId = body.dataset.tabGroupBodyId!
  const bodyRect = body.getBoundingClientRect()
  const panel = body.parentElement?.getBoundingClientRect() ?? bodyRect
  const splitSide = resolvePaneColumnEdgeZone(panel, bodyRect, point, false)
  const { left, top, width, height } = splitSide ? panel : bodyRect
  const wide = splitSide === 'left' || splitSide === 'right'
  return {
    kind: 'area',
    rect: {
      left: splitSide === 'right' ? left + width / 2 : left,
      top: splitSide === 'down' ? top + height / 2 : top,
      width: wide ? width / 2 : width,
      height: splitSide && !wide ? height / 2 : height
    },
    spot: { ...workspace, groupId, ...(splitSide ? { splitSide } : {}) }
  }
}

/** Terminals and pages are drawn over a group's body, not inside it. */
function bodyAt(hit: Element | null, x: number, y: number): HTMLElement | undefined {
  const surface = hit?.closest<HTMLElement>(SURFACE)
  return [...(surface?.querySelectorAll<HTMLElement>(BODY) ?? [])].find((body) => {
    const { left, right, top, bottom } = body.getBoundingClientRect()
    return x >= left && x < right && y >= top && y < bottom
  })
}

/** The other workspace a tab dragged from `from` would land in if let go here. */
export function tabSpotAt(x: number, y: number, from: WindowWorkspaceRef): HoveredTabSpot | null {
  const hit = document.elementFromPoint(x, y)
  const row = hit?.closest<HTMLElement>(ROW)
  if (row) {
    const identity = identityOfRow(row)
    const workspace = workspaceOfRow(row, from)
    if (workspace && !opensHere(workspace)) {
      return null
    }
    return hoveredIn(
      getWorktreeIdFromHostIdentity(identity),
      getExecutionHostIdFromWorktreeHostIdentity(identity),
      from,
      (workspace) => {
        const { left, top, width, height } = row.getBoundingClientRect()
        return {
          kind: 'row',
          rect: { left, top, width, height },
          spot: workspace
        }
      }
    )
  }
  const strip = hit?.closest<HTMLElement>(STRIP)
  if (strip) {
    return hoveredIn(strip.dataset.worktreeId!, undefined, from, (workspace) =>
      insertionIn(strip, { x, y }, workspace)
    )
  }
  const body = bodyAt(hit, x, y)
  return body
    ? hoveredIn(body.dataset.worktreeId!, undefined, from, (workspace) =>
        areaIn(body, { x, y }, workspace)
      )
    : shownWorkspaceAt(hit, from)
}
