import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type {
  TabGroup,
  WorkspaceVisibleTabType as TabCycleType
} from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { getGroupVisibleTabOrder } from '@/lib/workspace/tabs/order/group-tab-order'
import {
  getNextTabAcrossAllTypes,
  getNextTerminalCycleTab,
  getNextTabWithinActiveType,
  getPreviousRecentTab,
  type TypeCyclableTab
} from '@/lib/workspace/tabs/tab-type-cycle'
import type { AppState } from '@/store/types'
import {
  selectEmptyFloatingWorkspacePanelVisible,
  type EmptyFloatingWorkspacePanelState
} from '@/store/workspaces/floating/floating-workspace-panel-selector'
import { resolveBrowserWorkspaceOwner } from '../../../lib/browser/workspace/browser-workspace-source-resolution'
import { TOGGLE_FLOATING_TERMINAL_EVENT } from './floating-workspace-open-intent'
import { focusTerminalTabSurface } from '../../terminal-pane/input/focus/focus-terminal-tab-surface'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import type { KeybindingOverrides } from '../../../../../shared/keybindings/types'
import './floating-workspace-tab-creation'
import '../shortcuts/floating-workspace-shortcut-policy'

type FloatingWorkspaceTabSwitchMode = 'same-type' | 'all-types' | 'terminal'

type FloatingWorkspaceTabSwitchStore = Pick<
  AppState,
  | 'activeGroupIdByWorktree'
  | 'activateTab'
  | 'browserTabsByWorktree'
  | 'groupsByWorktree'
  | 'openFiles'
  | 'setActiveTab'
  | 'tabsByWorktree'
  | 'unifiedTabsByWorktree'
>

const FLOATING_WORKSPACE_PANEL_SELECTOR = '[data-floating-terminal-panel]'

type EmptyFloatingWorkspaceCloseShortcutEvent = Pick<
  KeyboardEvent,
  | 'altKey'
  | 'code'
  | 'ctrlKey'
  | 'key'
  | 'metaKey'
  | 'preventDefault'
  | 'repeat'
  | 'shiftKey'
  | 'stopImmediatePropagation'
  | 'stopPropagation'
>

function getActiveFloatingWorkspaceGroup(store: FloatingWorkspaceTabSwitchStore): TabGroup | null {
  const groups = store.groupsByWorktree[FLOATING_TERMINAL_WORKTREE_ID] ?? []
  const activeGroupId = store.activeGroupIdByWorktree[FLOATING_TERMINAL_WORKTREE_ID]
  if (activeGroupId) {
    const activeGroup = groups.find((group) => group.id === activeGroupId)
    if (activeGroup) {
      return activeGroup
    }
  }
  return groups.find((group) => group.activeTabId != null) ?? groups[0] ?? null
}

export function getFloatingWorkspaceVisibleTabs(
  group: TabGroup,
  groupTabs: FloatingWorkspaceTabSwitchStore['unifiedTabsByWorktree'][string],
  terminals: FloatingWorkspaceTabSwitchStore['tabsByWorktree'][string] | undefined,
  browsers: FloatingWorkspaceTabSwitchStore['browserTabsByWorktree'][string] | undefined,
  files: FloatingWorkspaceTabSwitchStore['openFiles'] | undefined
): TypeCyclableTab[] {
  return getGroupVisibleTabOrder(
    group,
    groupTabs,
    new Set(terminals?.map((tab) => tab.id)),
    new Set(
      files
        ?.filter((file) => file.worktreeId === FLOATING_TERMINAL_WORKTREE_ID)
        .map((file) => file.id)
    ),
    new Set(browsers?.map((tab) => tab.id)),
    new Set(groupTabs.filter((tab) => tab.contentType === 'simulator').map((tab) => tab.id))
  )
}

function getVisibleTabsFromStore(store: FloatingWorkspaceTabSwitchStore, group: TabGroup) {
  return getFloatingWorkspaceVisibleTabs(
    group,
    (store.unifiedTabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID] ?? []).filter(
      (tab) => tab.groupId === group.id
    ),
    store.tabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID],
    store.browserTabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID],
    store.openFiles
  )
}

function getFloatingWorkspaceActiveEntry(
  visibleTabs: readonly TypeCyclableTab[],
  group: TabGroup
): TypeCyclableTab | null {
  if (group.activeTabId) {
    const active = visibleTabs.find((tab) => tab.tabId === group.activeTabId)
    if (active) {
      return active
    }
  }
  return visibleTabs[0] ?? null
}

function getActiveIdsForFloatingEntry(entry: TypeCyclableTab): {
  activeBrowserTabId: string | null
  activeFileId: string | null
  activeTabId: string | null
  activeTabType: TabCycleType
} {
  return {
    activeBrowserTabId: entry.type === 'browser' ? entry.id : null,
    activeFileId: entry.type === 'editor' ? entry.id : null,
    activeTabId: entry.type === 'terminal' ? entry.id : null,
    activeTabType: entry.type
  }
}

function getFloatingWorkspaceBrowserTab(
  store: FloatingWorkspaceTabSwitchStore,
  browserTabId: string
): BrowserWorkspace | null {
  return (
    (store.browserTabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID] ?? []).find(
      (tab) => tab.id === browserTabId
    ) ?? null
  )
}

/** Resolve guest page IDs to live floating workspaces; stale/reordered closes are no-ops. Accept workspace IDs for callers already using that namespace. */
export function resolveFloatingWorkspaceBrowserWorkspaceId(
  store: Pick<AppState, 'browserTabsByWorktree' | 'browserPagesByWorkspace'>,
  sourceId: string
): string | null {
  return (
    resolveBrowserWorkspaceOwner(store, sourceId, FLOATING_TERMINAL_WORKTREE_ID)?.workspaceId ??
    null
  )
}

export function activateFloatingWorkspaceCyclableTab(
  store: FloatingWorkspaceTabSwitchStore,
  next: TypeCyclableTab
): void {
  if (next.tabId) {
    store.activateTab(next.tabId)
  }

  if (next.type === 'terminal') {
    store.setActiveTab(next.id)
    focusTerminalTabSurface(next.id)
    return
  }

  if (next.type === 'browser') {
    const workspace = getFloatingWorkspaceBrowserTab(store, next.id)
    if (workspace?.activePageId && typeof window !== 'undefined' && window.api?.browser) {
      void window.api.browser.notifyActiveTabChanged({ browserPageId: workspace.activePageId })
    }
  }
}

export function isFloatingWorkspacePanelFocused(
  doc: Pick<Document, 'activeElement'> | null = typeof document === 'undefined' ? null : document
): boolean {
  const active = doc?.activeElement
  return active instanceof HTMLElement && active.closest(FLOATING_WORKSPACE_PANEL_SELECTOR) !== null
}

// Use event-target membership when blur/IME churn leaves activeElement transiently body/null (F6/F7).
export function isEventTargetInsideFloatingWorkspacePanel(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.closest(FLOATING_WORKSPACE_PANEL_SELECTOR) !== null
}

export function isFloatingWorkspaceKeyTarget(target: EventTarget | null): boolean {
  return isEventTargetInsideFloatingWorkspacePanel(target) || isFloatingWorkspacePanelFocused()
}

export function resolveKeyboardWorkspaceId(
  target: EventTarget | null,
  activeWorktreeId: string | null
): string | null {
  return isEventTargetInsideFloatingWorkspacePanel(target)
    ? FLOATING_TERMINAL_WORKTREE_ID
    : activeWorktreeId
}

export function isFloatingWorkspaceTerminalInputTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false
  }
  if (target.closest(FLOATING_WORKSPACE_PANEL_SELECTOR) === null) {
    return false
  }
  return (
    target.classList?.contains('xterm-helper-textarea') === true ||
    target.closest('.xterm') !== null
  )
}

export function shouldMinimizeFloatingWorkspacePanelOnCloseShortcut({
  floatingTerminalOpen,
  floatingVisibleTabCount
}: {
  floatingTerminalOpen: boolean
  floatingVisibleTabCount: number
}): boolean {
  return floatingTerminalOpen && floatingVisibleTabCount === 0
}

export function handleEmptyFloatingWorkspacePanelCloseShortcut(
  state: EmptyFloatingWorkspacePanelState,
  event: EmptyFloatingWorkspaceCloseShortcutEvent,
  platform: NodeJS.Platform,
  keybindings?: KeybindingOverrides
): boolean {
  if (
    event.repeat ||
    !selectEmptyFloatingWorkspacePanelVisible(state) ||
    !keybindingMatchesAction('tab.close', event, platform, keybindings, { context: 'app' })
  ) {
    return false
  }

  event.preventDefault()
  event.stopPropagation()
  event.stopImmediatePropagation()
  window.dispatchEvent(new Event(TOGGLE_FLOATING_TERMINAL_EVENT))
  return true
}

export function switchFloatingWorkspaceTab(
  store: FloatingWorkspaceTabSwitchStore,
  direction: number,
  mode: FloatingWorkspaceTabSwitchMode
): boolean {
  const group = getActiveFloatingWorkspaceGroup(store)
  if (!group) {
    return false
  }
  const visibleTabs = getVisibleTabsFromStore(store, group)
  if (visibleTabs.length <= 1) {
    return false
  }
  const active = getFloatingWorkspaceActiveEntry(visibleTabs, group)
  if (!active) {
    return false
  }
  const groupTabIdInNav =
    group.activeTabId && visibleTabs.some((entry) => entry.tabId === group.activeTabId)
      ? group.activeTabId
      : null

  const next =
    mode === 'terminal'
      ? getNextTerminalCycleTab(visibleTabs, active, direction)
      : mode === 'all-types'
        ? getNextTabAcrossAllTypes({
            tabs: visibleTabs,
            ...getActiveIdsForFloatingEntry(active),
            activeGroupTabId: groupTabIdInNav,
            direction
          })
        : getNextTabWithinActiveType({
            tabs: visibleTabs,
            ...getActiveIdsForFloatingEntry(active),
            activeGroupTabId: groupTabIdInNav,
            direction
          })

  if (!next) {
    return false
  }

  activateFloatingWorkspaceCyclableTab(store, next)
  return true
}

export function switchFloatingWorkspaceRecentTab(store: FloatingWorkspaceTabSwitchStore): boolean {
  const group = getActiveFloatingWorkspaceGroup(store)
  const next = group
    ? getPreviousRecentTab(
        getVisibleTabsFromStore(store, group),
        group.recentTabIds,
        group.activeTabId
      )
    : null
  if (!next) {
    return false
  }
  activateFloatingWorkspaceCyclableTab(store, next)
  return true
}
