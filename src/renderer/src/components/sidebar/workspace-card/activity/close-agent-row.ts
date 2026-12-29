import { useAppStore } from '@/store/index'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'
import { getStructuredAgentSessionTabsByPaneKey } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import { closeMountedTerminalLeaf } from '@/components/terminal-pane/layout/close/mounted-terminal-leaf-close-registry'
import { guardRunningTerminalClose } from '@/components/terminal/tab-lifecycle/running-terminal-close-guard'
import { createTerminalPtyOwnershipIndex } from '@/store/terminals/retirement/terminal-pty-ownership-index'
import { closeTerminalTab } from '@/components/terminal/tab-lifecycle/terminal-tab-actions'
import {
  closeUnmountedTerminalSplitPane,
  collectTerminalTabLeafIds
} from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-unmounted-split-close'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { dismissAgent } from '../../threads/unified/use-row-archive'

/** Closes the chat, tab or split pane behind an agent row; a row with nothing behind it is only dismissed. */
export function closeAgentRow(worktreeId: string, paneKey: string): void {
  const state = useAppStore.getState()
  const chat = getStructuredAgentSessionTabsByPaneKey(state.unifiedTabsByWorktree).get(paneKey)
  const pane = parsePaneKey(paneKey)
  const tab =
    chat?.worktreeId === worktreeId
      ? chat
      : state.unifiedTabsByWorktree[worktreeId]?.find(
          ({ contentType, entityId }) => contentType === 'terminal' && entityId === pane?.tabId
        )
  if (!tab) {
    dismissAgent(paneKey)
    return
  }
  if (tab.contentType === 'terminal' && pane) {
    const leafIds = collectTerminalTabLeafIds(state.terminalLayoutsByTabId[pane.tabId])
    if (leafIds.size > 0 && !leafIds.has(pane.leafId)) {
      // Closing the tab would stop panes this row does not stand for.
      dismissAgent(paneKey)
      return
    }
    if (leafIds.size > 1) {
      closeSplitPane(worktreeId, pane.tabId, pane.leafId)
      return
    }
  }
  dispatchWorkspaceTabCommand({
    type: 'close',
    target: { kind: 'tab', worktreeId, tabId: tab.id }
  })
}

function closeSplitPane(worktreeId: string, tabId: string, leafId: string): void {
  const leafPtyId = () =>
    useAppStore.getState().terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId?.[leafId]
  const askedPtyId = leafPtyId()
  guardRunningTerminalClose({
    terminalTabId: tabId,
    leafId,
    worktreeId,
    onClose: () => {
      const state = useAppStore.getState()
      const leafIds = collectTerminalTabLeafIds(state.terminalLayoutsByTabId[tabId])
      if (!leafIds.has(leafId)) {
        return
      }
      if (leafPtyId() !== askedPtyId) {
        // The pane restarted while it asked, so the answer was about another program.
        closeSplitPane(worktreeId, tabId, leafId)
        return
      }
      if (leafIds.size === 1) {
        // The other panes closed while this one asked; a tab close still asks for a pinned tab.
        closeTerminalTab(tabId, { reason: 'user', skipRunningProcessConfirm: true })
      } else if (!closeMountedTerminalLeaf(tabId, leafId)) {
        closeUnmountedTerminalSplitPane(
          { paneKey: `${tabId}:${leafId}`, worktreeId, tabId, leafId },
          createTerminalPtyOwnershipIndex(state)
        )
      }
    }
  })
}
