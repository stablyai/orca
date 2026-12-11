import type { KeybindingActionId, KeybindingContext } from '../../../../shared/keybindings/types'
import { floatingGroupIdOf } from '../../../../shared/floating-tab-group'
import { showClientCreationActionError } from '@/lib/workspace/creation/surface-policy/client-creation-action-error'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'
import { useAppStore } from '@/store'

/** The workspace floating panel that holds keyboard focus, with its group. */
export function focusedWorktreeFloatingPanel(): { worktreeId: string; groupId: string } | null {
  const worktreeId = document.activeElement
    ?.closest('[data-worktree-floating-panel]')
    ?.getAttribute('data-worktree-floating-panel')
  const groupId = worktreeId
    ? floatingGroupIdOf(useAppStore.getState().groupsByWorktree[worktreeId])
    : null
  return worktreeId && groupId ? { worktreeId, groupId } : null
}

/** With the panel focused, new-tab and close-tab shortcuts act on its group; every other
 *  shortcut, agents included, keeps acting on the main layout. */
export function handleWorktreeFloatingPanelShortcut(args: {
  event: KeyboardEvent
  context: KeybindingContext
  matchShortcut: (actionId: KeybindingActionId) => boolean
  notifyTerminalCapture: (actionId: KeybindingActionId) => void
}): boolean {
  const { event, context, matchShortcut, notifyTerminalCapture } = args
  const panel = event.repeat ? null : focusedWorktreeFloatingPanel()
  if (!panel) {
    return false
  }
  const state = useAppStore.getState()
  const create = (actionId: KeybindingActionId, run: () => Promise<void>): true => {
    event.preventDefault()
    notifyTerminalCapture(actionId)
    void run().catch(showClientCreationActionError)
    return true
  }
  if (matchShortcut('tab.newTerminal')) {
    return create('tab.newTerminal', () => state.openNewTerminalTabInActiveWorkspace(panel.groupId))
  }
  if (matchShortcut('tab.newBrowser')) {
    return create('tab.newBrowser', () => state.openNewBrowserTabInActiveWorkspace(panel.groupId))
  }
  if (matchShortcut('tab.newMarkdown')) {
    return create('tab.newMarkdown', () => state.openNewMarkdownInActiveWorkspace(panel.groupId))
  }
  if (!matchShortcut('tab.close')) {
    return false
  }
  const tabId = state.groupsByWorktree[panel.worktreeId]?.find(
    (group) => group.id === panel.groupId
  )?.activeTabId
  // Why claim even when the terminal pane closes it: the main layout must not close its own tab too.
  if (
    tabId &&
    dispatchWorkspaceTabCommand({
      type: 'close',
      target: { kind: 'tab', worktreeId: panel.worktreeId, tabId },
      context
    })
  ) {
    event.preventDefault()
    notifyTerminalCapture('tab.close')
  }
  return true
}
