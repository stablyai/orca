import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { selectFloatingWorkspacePanelVisible } from '@/store/workspaces/floating/floating-workspace-panel-selector'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { getActiveSidebarWorkspaceId } from '../../../../../shared/workspace/identity/workspace-scope'

type Surface = 'main' | 'floating'
type Reveal = {
  worktreeId: string
  tabId: string
  signal: AbortSignal
  commit: () => void
  retire: () => void
  cancel: () => void
}

const reveals: Partial<Record<Surface, Reveal>> = {}
const generation = { main: 0, floating: 0 }
const readyTabs: Record<Surface, Set<{ worktreeId?: string; tabId: string }>> = {
  main: new Set(),
  floating: new Set()
}

function surfaceFor(worktreeId: string): Surface {
  return worktreeId === FLOATING_TERMINAL_WORKTREE_ID ? 'floating' : 'main'
}

export function activitySurfaceRevealGeneration(surface: Surface): number {
  return generation[surface]
}

export function cancelActivitySurfaceReveal(worktreeId: string): void {
  const reveal = reveals[surfaceFor(worktreeId)]
  if (reveal?.worktreeId === worktreeId) {
    reveal.cancel()
  }
}

export function getActivitySurfaceReveal(
  surface: Surface,
  tabId?: string,
  worktreeId?: string
): Reveal | undefined {
  const reveal = reveals[surface]
  return reveal &&
    (tabId === undefined || reveal.tabId === tabId) &&
    (worktreeId === undefined || reveal.worktreeId === worktreeId)
    ? reveal
    : undefined
}

export function registerActivitySurfaceReadiness(
  surface: Surface,
  tabId: string,
  worktreeId?: string
): () => void {
  const ready = { tabId, worktreeId }
  readyTabs[surface].add(ready)
  return () => {
    readyTabs[surface].delete(ready)
  }
}

function ownsSelection(state: AppState, worktreeId: string, tabId: string): boolean {
  if (surfaceFor(worktreeId) === 'floating') {
    if (!selectFloatingWorkspacePanelVisible(state)) {
      return false
    }
  } else if (
    state.activeView !== 'terminal' ||
    getActiveSidebarWorkspaceId(state.activeWorkspaceKey, state.activeWorktreeId) !== worktreeId
  ) {
    return false
  }
  const tab = selectActiveTabForWorktree(state, worktreeId)
  if (tab && tab.contentType !== 'terminal') {
    return tab.contentType === 'agent-session' && tab.id === tabId
  }
  const hasGroups = (state.groupsByWorktree[worktreeId]?.length ?? 0) > 0
  const tabType = state.activeTabTypeByWorktree[worktreeId] ?? state.activeTabType
  if (!hasGroups && tabType !== 'terminal') {
    return false
  }
  const terminalId = hasGroups
    ? tab?.entityId
    : (state.activeTabIdByWorktree[worktreeId] ?? state.activeTabId)
  return (
    terminalId === tabId &&
    state.tabsByWorktree[worktreeId]?.some((item) => item.id === tabId) === true
  )
}

export function isActivitySurfaceSelected(worktreeId: string, tabId: string): boolean {
  return ownsSelection(useAppStore.getState(), worktreeId, tabId)
}

/** The selected surface owns default focus suppression until its matching receiver is ready. */
export function beginActivitySurfaceReveal(
  worktreeId: string,
  tabId: string,
  attempt: AbortSignal
): Reveal {
  const surface = surfaceFor(worktreeId)
  reveals[surface]?.cancel()
  generation[surface] += 1
  const readyAtStart = [...readyTabs[surface]].find(
    (ready) => ready.tabId === tabId && (!ready.worktreeId || ready.worktreeId === worktreeId)
  )
  const lifetime = new AbortController()
  let unsubscribe: (() => void) | undefined
  const retire = (): void => {
    unsubscribe?.()
    unsubscribe = undefined
    if (reveals[surface] === reveal) {
      delete reveals[surface]
    }
  }
  const cancel = (): void => {
    retire()
    lifetime.abort()
  }
  const commit = (): void => {
    if (reveals[surface] !== reveal) {
      return
    }
    const state = useAppStore.getState()
    if (!ownsSelection(state, worktreeId, tabId)) {
      cancel()
      return
    }
    const groupId = state.activeGroupIdByWorktree[worktreeId]
    const hostId = state.activeWorkspaceExecutionHostId
    unsubscribe = useAppStore.subscribe((current, previous) => {
      if (
        current.activeGroupIdByWorktree[worktreeId] !== groupId ||
        (surface === 'main' && current.activeWorkspaceExecutionHostId !== hostId)
      ) {
        cancel()
        return
      }
      if (
        (current.activeView !== previous.activeView ||
          current.activeWorkspaceKey !== previous.activeWorkspaceKey ||
          current.activeWorktreeId !== previous.activeWorktreeId ||
          current.activeTabId !== previous.activeTabId ||
          current.activeTabType !== previous.activeTabType ||
          current.activeTabTypeByWorktree[worktreeId] !==
            previous.activeTabTypeByWorktree[worktreeId] ||
          current.activeTabIdByWorktree[worktreeId] !==
            previous.activeTabIdByWorktree[worktreeId] ||
          current.groupsByWorktree[worktreeId] !== previous.groupsByWorktree[worktreeId] ||
          current.unifiedTabsByWorktree[worktreeId] !==
            previous.unifiedTabsByWorktree[worktreeId] ||
          current.tabsByWorktree[worktreeId] !== previous.tabsByWorktree[worktreeId] ||
          current.floatingWorkspacePanelOpen !== previous.floatingWorkspacePanelOpen ||
          current.settings?.floatingTerminalEnabled !==
            previous.settings?.floatingTerminalEnabled) &&
        !ownsSelection(current, worktreeId, tabId)
      ) {
        cancel()
      }
    })
    if (readyAtStart && readyTabs[surface].has(readyAtStart)) {
      activitySurfaceRevealReady(reveal)
    }
  }
  const reveal = {
    worktreeId,
    tabId,
    signal: AbortSignal.any([attempt, lifetime.signal]),
    retire,
    cancel,
    commit
  }
  reveals[surface] = reveal
  return reveal
}

export function activitySurfaceRevealReady(reveal: Reveal | undefined): void {
  if (reveal) {
    // Other effects in this commit must see the same reveal ownership.
    queueMicrotask(reveal.retire)
  }
}
