import { focusTerminalTabSurface } from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import type { workspaceRevealTarget } from '@/lib/workspace/activation/workspace-navigation-target'
import { isTabOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { useAppStore } from '@/store/index'
import { isFloatingWorkspaceId } from '../../../../shared/workspace/identity/floating-workspace-worktree'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'

type RevealTarget = ReturnType<typeof workspaceRevealTarget>
const DEFERRED_REVEAL_TIMEOUT_MS = 5_000
let cancelPendingReveal: (() => void) | null = null

function selectTab(tab: Tab): boolean {
  const { worktreeId, id: tabId } = tab
  if (tab.contentType === 'agent-session') {
    return activateStructuredAgentSessionTab({ worktreeId, tabId })
  }
  const state = useAppStore.getState()
  state.focusGroup(worktreeId, tab.groupId)
  state.activateTab(tabId, { worktreeId })
  if (tab.contentType === 'terminal') {
    const activeLeafId = state.terminalLayoutsByTabId[tab.entityId]?.activeLeafId ?? null
    focusTerminalTabSurface(tab.entityId, activeLeafId)
  }
  return true
}

/** Wait for the routed tab to hydrate only while its original workspace remains selected. */
export function selectRevealedTabInWorktree(target: RevealTarget, tabId: string): boolean {
  cancelPendingReveal?.()
  const { worktreeId, executionHostId, signal } = target
  const { activeWorktreeId, activeWorkspaceExecutionHostId: selectedHost } = useAppStore.getState()
  const floating = isFloatingWorkspaceId(worktreeId)
  const current = () => {
    const state = useAppStore.getState()
    return (
      state.activeWorktreeId === activeWorktreeId &&
      state.activeWorkspaceExecutionHostId === selectedHost &&
      (floating ||
        (activeWorktreeId === worktreeId && (!selectedHost || selectedHost === executionHostId))) &&
      target.isLive() &&
      isTabOwnedByThisWindow(worktreeId, tabId, executionHostId)
    )
  }
  const findTab = () => {
    const state = useAppStore.getState()
    const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
    const [tab, duplicate] = tabs.filter((candidate) => candidate.id === tabId)
    return tab &&
      !duplicate &&
      tab.worktreeId === worktreeId &&
      target.ownsTab(state, tab.executionHostId)
      ? tab
      : undefined
  }
  if (!current()) {
    return false
  }
  const tab = findTab()
  if (tab) {
    return selectTab(tab)
  }
  const unsubscribe = useAppStore.subscribe((state, previous) => {
    if (
      state.unifiedTabsByWorktree[worktreeId] === previous.unifiedTabsByWorktree[worktreeId] &&
      state.deleteStateByWorktreeId === previous.deleteStateByWorktreeId &&
      workspaceOwnerKeys.every((key) => state[key] === previous[key])
    ) {
      return
    }
    if (!current()) {
      cleanup()
      return
    }
    const hydrated = findTab()
    if (hydrated) {
      cleanup()
      selectTab(hydrated)
    }
  })
  const timer = setTimeout(() => cleanup(), DEFERRED_REVEAL_TIMEOUT_MS)
  const cleanup = (): void => {
    clearTimeout(timer)
    unsubscribe()
    signal?.removeEventListener('abort', cleanup)
    if (cancelPendingReveal === cleanup) {
      cancelPendingReveal = null
    }
  }
  cancelPendingReveal = cleanup
  signal?.addEventListener('abort', cleanup, { once: true })
  return false
}
