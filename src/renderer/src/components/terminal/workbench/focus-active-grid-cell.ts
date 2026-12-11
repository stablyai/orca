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

/** The selected split's body; pages and chats render in overlays laid over it, not inside it. */
function groupBodyRect(workspaceId: string, groupId: string | null): DOMRect | null {
  if (!groupId) {
    return null
  }
  const body = document.querySelector(
    `[data-tab-group-body-id="${cssString(groupId)}"][data-worktree-id="${cssString(workspaceId)}"]`
  )
  return body ? body.getBoundingClientRect() : null
}

function centreInside(element: Element, rect: DOMRect): boolean {
  const box = element.getBoundingClientRect()
  const x = box.left + box.width / 2
  const y = box.top + box.height / 2
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
}

/**
 * An editor, page or chat composer of the active cell: chat renders beside the cell, keyed by its tab.
 * With several splits showing, the selected split's target wins; another split's is only a fallback.
 */
function nonTerminalTarget(
  workspaceId: string,
  unifiedTabId: string | null,
  groupId: string | null
): HTMLElement | null {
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
  const selected = groupBodyRect(workspaceId, groupId)
  for (const root of roots) {
    const shown = [
      ...root.querySelectorAll<HTMLElement>(
        '[contenteditable="true"], .monaco-editor textarea, webview'
      )
    ].filter(isShown)
    const target = (selected && shown.find((el) => centreInside(el, selected))) ?? shown[0]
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
  const selectedSplit = (): { groupId: string | null; unifiedTabId: string | null } => {
    const state = useAppStore.getState()
    const groupId = state.activeGroupIdByWorktree[activeWorktreeId] ?? null
    const unifiedTabId =
      state.groupsByWorktree[activeWorktreeId]?.find((group) => group.id === groupId)
        ?.activeTabId ?? null
    return { groupId, unifiedTabId }
  }
  const { groupId, unifiedTabId } = selectedSplit()
  const stillSelected = (): boolean => {
    const state = useAppStore.getState()
    const now = selectedSplit()
    return (
      request === latestRequest &&
      // Settings or another view opened meanwhile: leave its focus alone.
      state.activeView === 'terminal' &&
      state.activeWorktreeId === activeWorktreeId &&
      state.activeTabId === activeTabId &&
      // Another split or tab chosen meanwhile (a chat keeps activeTabId): that choice wins.
      now.groupId === groupId &&
      now.unifiedTabId === unifiedTabId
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
  // Two frames, like the terminal path: the destination may still be mounting.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (!stillSelected()) {
        return
      }
      const target = nonTerminalTarget(activeWorktreeId, unifiedTabId, groupId)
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
