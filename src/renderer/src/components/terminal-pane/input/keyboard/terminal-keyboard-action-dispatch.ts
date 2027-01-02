import { toggleWorkspacePaneExpansion } from '@/components/tab-group/expanded-tab-group'
import {
  getAdjacentPaneFocus,
  terminalPanesInLayoutOrder
} from '@/components/tab-group/focus-adjacent-pane'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { PaneCwdMap } from '../../layout/split/resolve-split-cwd'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import { copyTerminalSelectionFromUserInput } from '../../clipboard/terminal-selection-copy'
import { copyTerminalPaneAgentSessionId } from '../../clipboard/terminal-pane-menu-copy-actions'
import { splitTerminalPaneWithInheritedCwd } from '../../layout/split/terminal-pane-split-with-inherited-cwd'
import {
  markTerminalFollowOutput,
  markTerminalPinnedViewport,
  syncTerminalScrollIntentFromViewport
} from '@/lib/pane-manager/terminal-scroll/terminal-scroll-intent'
import type { resolveTerminalShortcutAction as resolveTerminalKeyboardShortcutAction } from './terminal-shortcut-policy'
import { equalizeTerminalPanes } from '../../layout/ownership/terminal-pane-layout-owner-commands'

type TerminalShortcutAction = NonNullable<ReturnType<typeof resolveTerminalKeyboardShortcutAction>>

type ActionDispatchContext = {
  tabId: string
  worktreeId: string
  fallbackCwd: string
  expandedPaneIdRef: React.RefObject<number | null>
  setExpandedPane: (paneId: number | null) => void
  restoreExpandedLayout: () => void
  refreshPaneSizes: (focusActive: boolean) => void
  persistLayoutSnapshot: () => void
  toggleExpandPane: (paneId: number, options?: { focus?: boolean }) => void
  setSearchOpen: React.Dispatch<React.SetStateAction<boolean>>
  focusSearchInput: () => void
  searchOpenRef: React.RefObject<boolean>
  onRequestClosePane: (paneId: number) => void
  onClearPaneScrollback: (pane: ManagedPane) => void
  onSetTitle: (paneId: number) => void
  onClearPaneTitle: (paneId: number) => void
  paneTransportsRef: React.RefObject<Map<number, PtyTransport>>
  paneCwdRef: React.RefObject<PaneCwdMap>
  managerRef: React.RefObject<PaneManager | null>
  getKeyboardSplitTelemetrySource: () => 'contextual_tour' | 'keyboard'
  armNativeOnlyShortcut: (event: KeyboardEvent) => void
}

function toggleActivePaneExpansion(
  manager: PaneManager,
  { worktreeId, tabId, toggleExpandPane }: ActionDispatchContext
): boolean {
  const panes = manager.getPanes()
  if (panes.length > 1) {
    toggleExpandPane((manager.getActivePane() ?? panes[0]).id)
    return true
  }
  return panes.length === 1 && toggleWorkspacePaneExpansion(worktreeId, tabId)
}

/** Dispatches matched shortcuts while preserving repeat and companion-key ownership. */
export function dispatchTerminalShortcutAction(
  action: TerminalShortcutAction,
  event: KeyboardEvent,
  manager: PaneManager,
  context: ActionDispatchContext
): void {
  const {
    tabId,
    worktreeId,
    fallbackCwd,
    expandedPaneIdRef,
    setExpandedPane,
    restoreExpandedLayout,
    refreshPaneSizes,
    persistLayoutSnapshot,
    setSearchOpen,
    focusSearchInput,
    searchOpenRef,
    onRequestClosePane,
    onClearPaneScrollback,
    onSetTitle,
    onClearPaneTitle,
    paneTransportsRef,
    paneCwdRef,
    managerRef,
    getKeyboardSplitTelemetrySource,
    armNativeOnlyShortcut
  } = context

  if (action.type === 'selectAll') {
    const pane = manager.getActivePane() ?? manager.getPanes()[0]
    if (!pane) {
      return
    }
    if (!event.repeat) {
      armNativeOnlyShortcut(event)
      pane.terminal.selectAll()
    }
    event.preventDefault()
    event.stopImmediatePropagation()
    return
  }
  if (action.type === 'copySelection') {
    const pane = manager.getActivePane() ?? manager.getPanes()[0]
    if (!pane || !pane.terminal.getSelection()) {
      return
    }
    event.preventDefault()
    event.stopImmediatePropagation()
    if (!event.repeat) {
      armNativeOnlyShortcut(event)
      void copyTerminalSelectionFromUserInput(pane.terminal, 'keyboard').catch(() => {})
    }
    return
  }
  if (action.type === 'copySessionId') {
    // Consume held repeats too so a user-chosen chord never leaks into the agent's input.
    event.preventDefault()
    event.stopImmediatePropagation()
    if (!event.repeat) {
      armNativeOnlyShortcut(event)
      void copyTerminalPaneAgentSessionId(manager.getActivePane() ?? manager.getPanes()[0], tabId)
    }
    return
  }
  if (action.type === 'focusPane') {
    const panes = terminalPanesInLayoutOrder(tabId, manager.getPanes())
    const active = manager.getActivePane() ?? panes[0]
    const index = panes.findIndex((pane) => pane.id === active?.id)
    if (index === -1) {
      return
    }
    const forward = action.direction === 'next'
    const sibling = panes[index + (forward ? 1 : -1)]
    const crossGroup = sibling
      ? undefined
      : getAdjacentPaneFocus(worktreeId, { terminalId: tabId }, action.direction, action.allTypes)
    if (!crossGroup && panes.length < 2) {
      return
    }
    event.preventDefault()
    event.stopImmediatePropagation()
    if (event.repeat) {
      return
    }
    const expanded = expandedPaneIdRef.current !== null
    if (crossGroup) {
      // Hand the expansion over first: collapsing this pane would restore the split.
      crossGroup()
      if (expanded) {
        setExpandedPane(null)
        restoreExpandedLayout()
        // A deferred terminal refocus would pull the caret back from the next group.
        refreshPaneSizes(false)
        persistLayoutSnapshot()
      }
    } else {
      const target = sibling ?? panes[forward ? 0 : panes.length - 1]
      if (expanded && expandedPaneIdRef.current !== target.id) {
        context.toggleExpandPane(target.id, { focus: false })
      }
      manager.setActivePane(target.id, { focus: true, interaction: 'user' })
    }
    return
  }
  if (event.repeat) {
    if (action.type === 'scrollViewport') {
      // Repeats of a held scroll key must not reach the terminal program.
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    return
  }
  if (action.type === 'toggleSearch') {
    event.preventDefault()
    event.stopImmediatePropagation()
    if (searchOpenRef.current) {
      focusSearchInput()
    } else {
      setSearchOpen(true)
    }
    return
  }
  if (action.type === 'clearActivePane') {
    event.preventDefault()
    event.stopImmediatePropagation()
    const pane = manager.getActivePane() ?? manager.getPanes()[0]
    if (pane) {
      onClearPaneScrollback(pane)
    }
    return
  }
  if (action.type === 'scrollViewport') {
    event.preventDefault()
    event.stopImmediatePropagation()
    const pane = manager.getActivePane() ?? manager.getPanes()[0]
    if (!pane) {
      return
    }
    if (action.position === 'top') {
      markTerminalPinnedViewport(pane.terminal)
      pane.terminal.scrollToLine(0)
    } else {
      markTerminalFollowOutput(pane.terminal)
      pane.terminal.scrollToBottom()
    }
    syncTerminalScrollIntentFromViewport(pane.terminal)
    return
  }
  if (action.type === 'equalizePaneSizes') {
    event.preventDefault()
    event.stopImmediatePropagation()
    if (expandedPaneIdRef.current !== null) {
      return
    }
    equalizeTerminalPanes({ worktreeId, tabId, getManager: () => managerRef.current }, (current) =>
      (current.getActivePane() ?? current.getPanes()[0])?.terminal.focus()
    )
    return
  }
  if (action.type === 'toggleExpandActivePane') {
    if (toggleActivePaneExpansion(manager, context)) {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    return
  }
  if (action.type === 'setTitle') {
    event.preventDefault()
    event.stopImmediatePropagation()
    const pane = manager.getActivePane() ?? manager.getPanes()[0]
    if (pane) {
      onSetTitle(pane.id)
    }
    return
  }
  if (action.type === 'clearPaneTitle') {
    event.preventDefault()
    event.stopImmediatePropagation()
    const pane = manager.getActivePane() ?? manager.getPanes()[0]
    if (pane) {
      onClearPaneTitle(pane.id)
    }
    return
  }
  if (action.type === 'closeActivePane') {
    event.preventDefault()
    event.stopImmediatePropagation()
    const pane = manager.getActivePane() ?? manager.getPanes()[0]
    if (pane) {
      onRequestClosePane(pane.id)
    }
    return
  }
  if (action.type === 'splitActivePane') {
    event.preventDefault()
    event.stopImmediatePropagation()
    if (expandedPaneIdRef.current !== null) {
      setExpandedPane(null)
      restoreExpandedLayout()
      refreshPaneSizes(true)
      persistLayoutSnapshot()
    }
    const pane = manager.getActivePane() ?? manager.getPanes()[0]
    if (!pane) {
      return
    }
    splitTerminalPaneWithInheritedCwd({
      worktreeId,
      tabId,
      manager,
      getManager: () => managerRef.current,
      paneTransports: paneTransportsRef.current,
      paneCwdMap: paneCwdRef.current,
      fallbackCwd,
      pane,
      direction: action.direction,
      source: getKeyboardSplitTelemetrySource()
    })
  }
}
