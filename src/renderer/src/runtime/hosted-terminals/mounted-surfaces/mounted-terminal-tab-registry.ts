import { holdPairedTeammateView } from '../../rpc/subscriptions/paired-teammate-view-holds'
import {
  activePaneIsCoveredByNativeChat,
  paneIsCoveredByNativeChat
} from '@/lib/pane-manager/pane-focus/native-chat-covered-pane'
import { isTerminalImeInputContextRefocusPending } from '@/lib/text-input/ime/terminal-ime-input-context-refresh'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { resolveLeafIdForManager } from '@/lib/pane-manager/pane-key-resolution'

export type RegisteredTerminalTab = {
  tabId: string
  worktreeId: string
  getManager: () => PaneManager | null
  getContainer: () => HTMLDivElement | null
  getPtyIdForPane: (paneId: number) => string | null
  getTabWideAgentHintLeafId: () => string | null
  hasUndeliveredInput: () => boolean
}

type RegisteredTerminalTabKey = string

const registeredTabs = new Map<RegisteredTerminalTabKey, RegisteredTerminalTab>()
const tabRegisteredAt = new Map<RegisteredTerminalTabKey, number>()
const changeListeners = new Set<(tab?: RegisteredTerminalTab) => void>()

function notifyMountedTerminalTabsChanged(tab: RegisteredTerminalTab): void {
  for (const listener of changeListeners) {
    listener(tab)
  }
}

/** Called on mount, unmount, and an explicit leaf focus. */
export function subscribeMountedTerminalTabChanges(
  listener: (tab?: RegisteredTerminalTab) => void
): () => void {
  changeListeners.add(listener)
  return () => {
    changeListeners.delete(listener)
  }
}

function registeredTerminalTabKey(worktreeId: string, tabId: string): RegisteredTerminalTabKey {
  return `${worktreeId}\0${tabId}`
}

export function mountedTerminalTabEntries(): IterableIterator<
  [RegisteredTerminalTabKey, RegisteredTerminalTab]
> {
  return registeredTabs.entries()
}

export function getMountedTerminalTabRegisteredAt(
  key: RegisteredTerminalTabKey
): number | undefined {
  return tabRegisteredAt.get(key)
}

export function findRegisteredTerminalTab(
  tabId: string,
  worktreeId?: string
): { key: RegisteredTerminalTabKey; tab: RegisteredTerminalTab } | null {
  if (worktreeId !== undefined) {
    const key = registeredTerminalTabKey(worktreeId, tabId)
    const tab = registeredTabs.get(key)
    return tab ? { key, tab } : null
  }

  let match: { key: RegisteredTerminalTabKey; tab: RegisteredTerminalTab } | null = null
  for (const [key, tab] of registeredTabs) {
    if (tab.tabId !== tabId) {
      continue
    }
    // A tab id without its worktree is ambiguous; callers must fail closed.
    if (match) {
      return null
    }
    match = { key, tab }
  }
  return match
}

/** Unmounting the tab now would drop typing its host has not taken; parking restarts its clock meanwhile. */
export function hasUndeliveredTerminalInput(tabId: string, worktreeId: string): boolean {
  return findRegisteredTerminalTab(tabId, worktreeId)?.tab.hasUndeliveredInput() === true
}

/** True while the target TerminalPane is mounted (lifecycle effect ran). */
export function hasRegisteredRuntimeTerminalTab(tabId: string, worktreeId?: string): boolean {
  return findRegisteredTerminalTab(tabId, worktreeId) !== null
}

export function registerRuntimeTerminalTab(tab: RegisteredTerminalTab): () => void {
  const key = registeredTerminalTabKey(tab.worktreeId, tab.tabId)
  const releaseView = holdPairedTeammateView(tab.worktreeId)
  registeredTabs.set(key, tab)
  tabRegisteredAt.set(key, Date.now())
  notifyMountedTerminalTabsChanged(tab)
  return () => {
    releaseView?.()
    // React can mount a replacement before the old effect cleans up.
    if (registeredTabs.get(key) !== tab) {
      return
    }
    registeredTabs.delete(key)
    tabRegisteredAt.delete(key)
    notifyMountedTerminalTabsChanged(tab)
  }
}

export function focusRuntimeTerminalSurface(
  tabId: string,
  leafId?: string | null,
  worktreeId?: string
): boolean {
  const registered = findRegisteredTerminalTab(tabId, worktreeId)?.tab
  const manager = registered?.getManager()
  if (!manager) {
    return false
  }
  if (!leafId) {
    // Chat portal covers xterm; return handled to preserve composer focus and prevent DOM fallback (focus-terminal-tab-surface.ts).
    if (activePaneIsCoveredByNativeChat(manager)) {
      return true
    }
    const pane = manager.getActivePane()
    if (!pane) {
      return false
    }
    pane.terminal.focus()
    const textarea = pane.terminal.textarea
    return (
      !!textarea &&
      (document.activeElement === textarea || isTerminalImeInputContextRefocusPending(textarea))
    )
  }
  const resolution = resolveLeafIdForManager(tabId, leafId, manager)
  if (resolution.status !== 'resolved') {
    return false
  }
  const requestedPane = manager
    .getPanes()
    .find((candidate) => candidate.id === resolution.numericPaneId)
  // Covered-leaf activation lets chat claim its composer without xterm focus; explicit leaf requests still update active pane.
  manager.setActivePane(resolution.numericPaneId, {
    focus: !paneIsCoveredByNativeChat(requestedPane)
  })
  notifyMountedTerminalTabsChanged(registered!)
  return true
}
