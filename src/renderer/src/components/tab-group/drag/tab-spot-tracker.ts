import { getWorktreeSidebarDragAutoscroll } from '@/components/sidebar/worktree-list/drag/worktree-sidebar-drag-autoscroll'
import {
  requestVirtualizedScrollAnchorRecord,
  supersedeVirtualizedScrollAnchorRestore
} from '@/lib/list-interaction/virtualized-scrolling/requestVirtualizedScrollAnchorRecord'
import type { WindowWorkspaceRef } from '#shared/window-ownership/window-claims'
import { rowWorkspaceAt, tabSpotAt, type HoveredTabSpot } from './tab-workspace-spot'
import {
  holdOverWorkspace,
  keepHeldWorkspace,
  leaveHeldWorkspace,
  stopHolding
} from './workspace-hold-preview'

let shown: HoveredTabSpot | null = null
const listeners = new Set<() => void>()

export const readShownTabSpot = (): HoveredTabSpot | null => shown

export function subscribeShownTabSpot(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function show(next: HoveredTabSpot | null): void {
  if (next !== shown) {
    shown = next
    listeners.forEach((listener) => listener())
  }
}

type Pointer = { x: number; y: number; from: WindowWorkspaceRef; onWorkspaceOpen?: () => void }

let at: Pointer | null = null
let frame: number | null = null
let lastFrameAt = 0

const WORKSPACE_LISTS = '[data-worktree-sidebar], [data-thread-workspaces]'

export function workspaceListAt(x: number, y: number): HTMLElement | null {
  return document.elementFromPoint(x, y)?.closest<HTMLElement>(WORKSPACE_LISTS) ?? null
}

function look({ x, y, from, onWorkspaceOpen }: Pointer): void {
  show(tabSpotAt(x, y, from))
  holdOverWorkspace(rowWorkspaceAt(x, y, from), onWorkspaceOpen)
}

function scrollList(now: number): void {
  const elapsedMs = now - lastFrameAt
  lastFrameAt = now
  frame = null
  if (!at) {
    return
  }
  const { x, y } = at
  const list = workspaceListAt(x, y)
  if (!list) {
    return
  }
  const scrolled = getWorktreeSidebarDragAutoscroll({
    point: { clientX: x, clientY: y },
    containerRect: list.getBoundingClientRect(),
    scrollTop: list.scrollTop,
    scrollHeight: list.scrollHeight,
    clientHeight: list.clientHeight,
    elapsedMs
  })
  if (scrolled) {
    supersedeVirtualizedScrollAnchorRestore(list, scrolled.scrollTop)
    list.scrollTop = scrolled.scrollTop
    requestVirtualizedScrollAnchorRecord(list)
    // The rows moved under a resting pointer.
    look(at)
  }
  frame = window.requestAnimationFrame(scrollList)
}

/** Outlines where the tab would land here, scrolls the workspace list under it near its edges, and opens a workspace it rests on. */
export function followTabSpot(
  x: number,
  y: number,
  from: WindowWorkspaceRef,
  onWorkspaceOpen?: () => void
): HoveredTabSpot | null {
  at = { x, y, from, onWorkspaceOpen }
  look(at)
  if (frame === null) {
    lastFrameAt = performance.now()
    frame = window.requestAnimationFrame(scrollList)
  }
  return shown
}

/** The tab is over nothing here; the drag goes on. */
export function clearTabSpot(): void {
  at = null
  stopHolding()
  if (frame !== null) {
    window.cancelAnimationFrame(frame)
    frame = null
  }
  show(null)
}

export function endTabSpot(): void {
  clearTabSpot()
  leaveHeldWorkspace()
}

/** The clear sent on release arrives before the drop's own question, so going back waits for that. */
const DROP_QUESTION_GRACE_MS = 1_000
let leaving: ReturnType<typeof setTimeout> | undefined

export function cancelTabSpotEnd(): void {
  clearTimeout(leaving)
}

/** Another window's drag left this one or ended. */
export function endTabSpotSoon(): void {
  cancelTabSpotEnd()
  clearTabSpot()
  leaving = setTimeout(endTabSpot, DROP_QUESTION_GRACE_MS)
}

/** A drag starting here makes the workspace another window's drag opened its own place, so it stays. */
export function beginTabSpot(): void {
  cancelTabSpotEnd()
  keepHeldWorkspace()
}
