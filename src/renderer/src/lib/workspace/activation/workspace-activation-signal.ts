import { clearWorktreeSleepIntent } from '@/lib/workspace/sleep/worktree-sleep-intent'

// Every accepted workspace activation, a reselect of the open one included, for views that end when
// the user goes anywhere (a store diff misses a reselect, which changes nothing). A refused open
// navigates nowhere, so it never signals.
const listeners = new Set<() => void>()
const terminalSelectionListeners = new Set<(workspaceId: string, tabId: string) => void>()
let passiveWorkspaceId: string | undefined
// A sibling selection releases workspace activation but cannot authorize this terminal's delayed wake.
let workspaceOpenedWithoutWake: string | undefined
const selectedTerminalIds = new Set<string>()

export function isPassiveWorkspaceActivation(workspaceId: string): boolean {
  return passiveWorkspaceId === workspaceId
}

export function getPassiveTerminalSelection(
  workspaceId: string,
  tabId: string
): 'waiting' | 'selected' | null {
  if (workspaceOpenedWithoutWake !== workspaceId) {
    return null
  }
  return selectedTerminalIds.has(tabId) ? 'selected' : 'waiting'
}

export function signalExplicitTerminalSelection(workspaceId: string, tabId: string): void {
  if (workspaceOpenedWithoutWake === workspaceId) {
    selectedTerminalIds.add(tabId)
  }
  if (isPassiveWorkspaceActivation(workspaceId)) {
    passiveWorkspaceId = undefined
    clearWorktreeSleepIntent(workspaceId)
  }
  for (const listener of terminalSelectionListeners) {
    listener(workspaceId, tabId)
  }
}

export function onExplicitTerminalSelection(
  listener: (workspaceId: string, tabId: string) => void
): () => void {
  terminalSelectionListeners.add(listener)
  return () => terminalSelectionListeners.delete(listener)
}

export function onWorkspaceActivation(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function prepareWorkspaceActivation(workspaceIdWithoutWake?: string): void {
  passiveWorkspaceId = workspaceIdWithoutWake
  workspaceOpenedWithoutWake = workspaceIdWithoutWake
  selectedTerminalIds.clear()
}

export function signalWorkspaceActivation(workspaceIdWithoutWake?: string): void {
  prepareWorkspaceActivation(workspaceIdWithoutWake)
  for (const listener of listeners) {
    listener()
  }
}
