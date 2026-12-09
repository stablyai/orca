import { useAppStore } from '@/store'
import { focusTerminalTabSurface } from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'

let latestRequest = 0

function cssString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function cellRoot(workspaceId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    `[data-workspace-surface-id="${cssString(workspaceId)}"]:not([inert])`
  )
}

function isShown(element: Element): boolean {
  const rect = element.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0 && !element.closest('[inert]')
}

/** An editor, page or chat composer of the active cell: chat renders beside the cell, keyed by its tab. */
function nonTerminalTarget(workspaceId: string, unifiedTabId: string | null): HTMLElement | null {
  const roots: ParentNode[] = []
  if (unifiedTabId) {
    const chat = document.querySelector(
      `[data-structured-agent-session-overlay-tab-id="${cssString(unifiedTabId)}"]`
    )
    if (chat) {
      roots.push(chat)
    }
  }
  const cell = cellRoot(workspaceId)
  if (cell) {
    roots.push(cell)
  }
  for (const root of roots) {
    const target = [
      ...root.querySelectorAll<HTMLElement>(
        '[contenteditable="true"], .monaco-editor textarea, webview'
      )
    ].find(isShown)
    if (target) {
      return target
    }
  }
  return null
}

/**
 * After a keyboard or button activation, keyboard focus follows into the active cell: its terminal, or
 * its editor, page or chat composer. Never another cell's terminal, and a later selection wins.
 */
export function focusActiveGridCell(): void {
  const request = ++latestRequest
  const { activeWorktreeId, activeTabType, activeTabId } = useAppStore.getState()
  if (!activeWorktreeId) {
    return
  }
  const stillSelected = (): boolean => {
    const state = useAppStore.getState()
    return (
      request === latestRequest &&
      // Settings or another view opened meanwhile: leave its focus alone.
      state.activeView === 'terminal' &&
      state.activeWorktreeId === activeWorktreeId &&
      state.activeTabId === activeTabId
    )
  }
  if (activeTabType === 'terminal' && activeTabId) {
    focusTerminalTabSurface(activeTabId, null, {
      shouldFocus: stillSelected,
      fallbackRoot: () => cellRoot(activeWorktreeId),
      // A terminal still restoring has no input yet; keys must not stay with another cell's terminal.
      onNoFallbackTarget: () => releaseFocusOutside(activeWorktreeId)
    })
    return
  }
  const unifiedTabId =
    useAppStore
      .getState()
      .groupsByWorktree[activeWorktreeId]?.find(
        (group) => group.id === useAppStore.getState().activeGroupIdByWorktree[activeWorktreeId]
      )?.activeTabId ?? null
  // Two frames, like the terminal path: the destination may still be mounting.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (!stillSelected()) {
        return
      }
      const target = nonTerminalTarget(activeWorktreeId, unifiedTabId)
      if (target) {
        target.focus()
        return
      }
      // Nothing to focus here: at least release focus another cell still holds.
      releaseFocusOutside(activeWorktreeId)
    })
  )
}

function releaseFocusOutside(workspaceId: string): void {
  const held = document.activeElement
  const cell = cellRoot(workspaceId)
  if (held instanceof HTMLElement && held !== document.body && !cell?.contains(held)) {
    held.blur()
  }
}
