import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { isWorkspaceSelectedForReveal } from '@/lib/workspace/ownership/select-revealed-tab'
import {
  currentWindowKey,
  ownerWindowKeyOfWorkspace
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import { selectStartPageShown, shownStartPage } from '@/store/slices/ui/start-page-state'
import type { AppState } from '@/store/types'
import type { WindowWorkspaceRef } from '#shared/window-ownership/window-claims'
import { returnFocusAfterTabDrag } from './tab-drag-focus-return'

/** As long as a dragged pane rests on a tab before that tab shows. */
export const DRAG_HOLD_PREVIEW_MS = 350

type Origin = {
  /** Null when the window showed no workspace. */
  workspaceKey: string | null
  hostId: AppState['activeWorkspaceExecutionHostId']
  view: AppState['activeView']
  /** Shown over the workspace, which opening one puts away. */
  startPageId?: number
}

let held: (WindowWorkspaceRef & { timer: ReturnType<typeof setTimeout> }) | null = null
let opened: (WindowWorkspaceRef & { origin: Origin }) | null = null

function showWorkspace(workspaceKey: string, hostId: Origin['hostId']): boolean {
  return (
    activateAndRevealWorkspace(workspaceKey, {
      ...(hostId ? { executionHostId: hostId } : {}),
      // The rows must not move under the pointer, and the dragged tab may be all it gets.
      revealInSidebar: false,
      clearSidebarFilters: false,
      providesInitialSurface: true
    }) !== false
  )
}

function goBack(preview: WindowWorkspaceRef & { origin: Origin }): void {
  // A switch the user made meanwhile stands.
  if (!isWorkspaceSelectedForReveal(useAppStore.getState(), preview)) {
    return
  }
  const { origin } = preview
  if (origin.workspaceKey === null) {
    useAppStore.getState().setActiveWorktree(null, undefined, { keepPendingCreation: true })
  } else if (!showWorkspace(origin.workspaceKey, origin.hostId)) {
    return
  }
  if (origin.view !== 'terminal') {
    useAppStore.getState().setActiveView(origin.view)
  }
  const { startPages, showStartPage } = useAppStore.getState()
  if (origin.startPageId && startPages.some(({ id }) => id === origin.startPageId)) {
    showStartPage(origin.startPageId)
  }
  if (origin.workspaceKey !== null) {
    returnFocusAfterTabDrag(origin.workspaceKey)
  }
}

function openHeld(workspace: WindowWorkspaceRef, onOpen?: () => void): void {
  const state = useAppStore.getState()
  const { activeWorktreeId: active, activeWorkspaceExecutionHostId: hostId, activeView } = state
  const stillOpened = opened && isWorkspaceSelectedForReveal(state, opened) ? opened : null
  const origin = stillOpened?.origin ?? {
    workspaceKey: active,
    hostId,
    view: activeView,
    startPageId: selectStartPageShown(state) ? shownStartPage(state.startPages)?.id : undefined
  }
  onOpen?.()
  if (showWorkspace(workspace.workspaceKey, workspace.hostId)) {
    opened =
      workspace.workspaceKey === origin.workspaceKey &&
      workspace.hostId === origin.hostId &&
      origin.view === 'terminal' &&
      !origin.startPageId
        ? null
        : { ...workspace, origin }
  }
}

/** False for one another window shows: only that window can open it. */
export function opensHere({ workspaceKey, hostId }: WindowWorkspaceRef): boolean {
  return ownerWindowKeyOfWorkspace(workspaceKey, hostId) === currentWindowKey()
}

export function isWorkspaceShown({ workspaceKey, hostId }: WindowWorkspaceRef): boolean {
  const state = useAppStore.getState()
  const { activeWorktreeId, activeWorkspaceExecutionHostId, activeView } = state
  // Strip and pane drops require the exact host ID used by the drag.
  return (
    activeWorktreeId === workspaceKey &&
    activeView === 'terminal' &&
    !selectStartPageShown(state) &&
    (activeWorkspaceExecutionHostId ??
      getResolvedExecutionHostIdForWorktree(state, workspaceKey)) === hostId
  )
}

export function stopHolding(): void {
  if (held) {
    clearTimeout(held.timer)
    held = null
  }
}

/** Opens the workspace whose row a dragged tab rests on, so the tab can be put in its place there. */
export function holdOverWorkspace(workspace: WindowWorkspaceRef | null, onOpen?: () => void): void {
  if (!workspace || isWorkspaceShown(workspace) || !opensHere(workspace)) {
    stopHolding()
    return
  }
  if (held?.workspaceKey === workspace.workspaceKey && held.hostId === workspace.hostId) {
    return
  }
  stopHolding()
  const timer = setTimeout(() => {
    held = null
    openHeld(workspace, onOpen)
  }, DRAG_HOLD_PREVIEW_MS)
  held = { ...workspace, timer }
}

export function isHeldWorkspaceOpen(): boolean {
  return (
    opened !== null &&
    // Opened from under the start page, the workspace dragged from is still its own place.
    opened.workspaceKey !== opened.origin.workspaceKey &&
    isWorkspaceSelectedForReveal(useAppStore.getState(), opened)
  )
}

/** The tab landed, so the workspace stays open; call the result if it did not land after all. */
export function keepHeldWorkspace(): () => void {
  stopHolding()
  const kept = opened
  opened = null
  return () => {
    if (kept) {
      goBack(kept)
    }
  }
}

/** The drag ended elsewhere: shows the workspace it started from again. */
export function leaveHeldWorkspace(): void {
  keepHeldWorkspace()()
}
