import { paneIsCoveredByNativeChat } from '@/lib/pane-manager/pane-focus/native-chat-covered-pane'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { findRegisteredTerminalTab } from '@/runtime/hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'
import { useAppStore } from '@/store/index'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { TerminalCommandQuickCommand } from '#shared/terminal/quick-commands/terminal-quick-command-types'

export type QuickCommandTerminal = {
  worktreeId: string
  groupId: string
  tabId: string
  leafId: string
  ptyId: string
  incarnationId: string | null
  hostId: ExecutionHostId
}

export function captureQuickCommandTerminal(
  worktreeId: string,
  groupId: string
): QuickCommandTerminal | null {
  const state = useAppStore.getState()
  const group = state.groupsByWorktree[worktreeId]?.find((item) => item.id === groupId)
  const tab = state.unifiedTabsByWorktree[worktreeId]?.find(
    (item) => item.id === group?.activeTabId && item.groupId === groupId
  )
  if (tab?.contentType !== 'terminal') {
    return null
  }
  const mounted = findRegisteredTerminalTab(tab.entityId, worktreeId)?.tab
  const pane = mounted?.getManager()?.getActivePane()
  if (
    !mounted?.sendQuickCommand ||
    !pane?.container.checkVisibility({ visibilityProperty: true }) ||
    paneIsCoveredByNativeChat(pane)
  ) {
    return null
  }
  const pty = mounted.getQuickCommandPty?.(pane.id)
  if (!pty) {
    return null
  }
  return {
    worktreeId,
    groupId,
    tabId: tab.entityId,
    leafId: pane.leafId,
    ...pty,
    hostId: getExecutionHostIdForWorktree(state, worktreeId)
  }
}

export function sendToQuickCommandTerminal(
  worktreeId: string,
  groupId: string,
  target: QuickCommandTerminal,
  command: TerminalCommandQuickCommand
): boolean {
  // A menu can outlive a pane, a tab switch, or a shell restart. Never send to its replacement.
  const current = captureQuickCommandTerminal(worktreeId, groupId)
  if (
    !current ||
    current.worktreeId !== target.worktreeId ||
    current.groupId !== target.groupId ||
    current.hostId !== target.hostId ||
    current.tabId !== target.tabId ||
    current.leafId !== target.leafId ||
    current.ptyId !== target.ptyId ||
    current.incarnationId !== target.incarnationId
  ) {
    return false
  }
  return (
    findRegisteredTerminalTab(current.tabId, worktreeId)?.tab.sendQuickCommand?.(command) ?? false
  )
}
