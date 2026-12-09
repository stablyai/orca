import { useCallback, useEffect, useRef, type RefObject } from 'react'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { floatingGroupIdOf } from '../../../../shared/floating-tab-group'
import { focusTerminalTabSurface } from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { useAppStore } from '@/store'
import { consumeWorktreeFloatingPanelFocusRequest } from './worktree-floating-panel-focus-request'

// A fresh terminal mounts its xterm after its PTY spawns; stop waiting after about a second.
const MAX_FOCUS_WAIT_FRAMES = 60
const focusFrameIds = new WeakMap<HTMLElement, number>()

function activeFloatingTab(worktreeId: string): Tab | null {
  const state = useAppStore.getState()
  const floatingGroupId = floatingGroupIdOf(state.groupsByWorktree[worktreeId])
  const group = state.groupsByWorktree[worktreeId]?.find((entry) => entry.id === floatingGroupId)
  return (
    state.unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.id === group?.activeTabId) ?? null
  )
}

/** True while nothing outside the panel claimed focus after it opened from `opener`. */
function focusStillPanels(panel: HTMLElement, opener: Element | null): boolean {
  const active = document.activeElement
  return !active || active === document.body || active === opener || panel.contains(active)
}

function focusActiveTab(
  panel: HTMLElement,
  worktreeId: string,
  framesLeft: number,
  opener: Element | null
): number {
  return requestAnimationFrame(() => {
    // A click elsewhere while the terminal mounts wins over the deferred panel focus.
    const shouldFocus = (): boolean => focusStillPanels(panel, opener)
    if (!shouldFocus()) {
      return
    }
    const activeTab = activeFloatingTab(worktreeId)
    if (activeTab?.contentType !== 'terminal') {
      panel.focus({ preventScroll: true })
      return
    }
    const helper = panel.querySelector(
      `[data-terminal-tab-id="${CSS.escape(activeTab.entityId)}"] .xterm-helper-textarea`
    )
    if (helper) {
      // Mounted: the shared helper handles split leaves and a chat composer over the terminal.
      focusTerminalTabSurface(activeTab.entityId, null, { shouldFocus })
      return
    }
    if (framesLeft > 0) {
      focusFrameIds.set(panel, focusActiveTab(panel, worktreeId, framesLeft - 1, opener))
      return
    }
    panel.focus({ preventScroll: true })
  })
}

function cancelFocusFrame(panel: HTMLElement | null): void {
  const frameId = panel ? focusFrameIds.get(panel) : undefined
  if (frameId !== undefined) {
    cancelAnimationFrame(frameId)
  }
}

/** Moves focus into the panel when it opens and gives it back to where it was when it hides. */
export function useWorktreeFloatingPanelFocus({
  panelRef,
  worktreeId,
  open,
  isWorktreeVisible
}: {
  panelRef: RefObject<HTMLDivElement | null>
  worktreeId: string
  open: boolean
  isWorktreeVisible: boolean
}): { focusPanelForShortcuts: () => void } {
  const previousOpenRef = useRef(open)
  const returnFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    const panel = panelRef.current
    const opened = open && !previousOpenRef.current
    const closed = !open && previousOpenRef.current
    previousOpenRef.current = open
    const requested = consumeWorktreeFloatingPanelFocusRequest(worktreeId)
    // Why: a workspace switch hides the panel too; focus belongs to the workspace shown next.
    if (!panel || !isWorktreeVisible) {
      return
    }
    if (open && (opened || requested)) {
      const active = document.activeElement
      returnFocusRef.current =
        active instanceof HTMLElement && !panel.contains(active) ? active : null
      cancelFocusFrame(panel)
      focusFrameIds.set(panel, focusActiveTab(panel, worktreeId, MAX_FOCUS_WAIT_FRAMES, active))
      return
    }
    if (closed) {
      cancelFocusFrame(panel)
      const target = returnFocusRef.current
      returnFocusRef.current = null
      const active = document.activeElement
      const focusLeftWithPanel = !active || active === document.body || panel.contains(active)
      if (target && document.contains(target) && focusLeftWithPanel) {
        requestAnimationFrame(() => target.focus({ preventScroll: true }))
      }
    }
  }, [isWorktreeVisible, open, panelRef, worktreeId])

  useEffect(() => {
    const panel = panelRef.current
    return () => cancelFocusFrame(panel)
  }, [panelRef])

  const focusPanelForShortcuts = useCallback(
    () => panelRef.current?.focus({ preventScroll: true }),
    [panelRef]
  )
  return { focusPanelForShortcuts }
}
