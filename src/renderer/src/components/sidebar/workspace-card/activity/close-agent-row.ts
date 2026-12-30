import { useAppStore } from '@/store/index'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'
import { getStructuredAgentSessionTabsByPaneKey } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import { closeMountedTerminalLeaf } from '@/components/terminal-pane/layout/close/mounted-terminal-leaf-close-registry'
import { guardRunningTerminalClose } from '@/components/terminal/tab-lifecycle/running-terminal-close-guard'
import { collectTabPtyIds } from '@/components/terminal/tab-lifecycle/terminal-close-ptys'
import { createTerminalPtyOwnershipIndex } from '@/store/terminals/retirement/terminal-pty-ownership-index'
import { closeTerminalTab } from '@/components/terminal/tab-lifecycle/terminal-tab-actions'
import {
  closeUnmountedTerminalSplitPane,
  collectTerminalTabLeafIds
} from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-unmounted-split-close'
import type { TerminalLayoutSnapshot } from '#shared/workspace-layout/terminal-tab-types'
import { collectLayoutLeafIdsInOrder } from '#shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { dismissAgent } from '../../threads/unified/use-row-archive'

/** Closes the chat, tab or split pane behind an agent row; a row with nothing behind it is only dismissed. */
export function closeAgentRow(worktreeId: string, paneKey: string): void {
  const state = useAppStore.getState()
  const pane = parsePaneKey(state.agentStatusByPaneKey.projection.legacyPaneKey(paneKey) ?? paneKey)
  const tab =
    getStructuredAgentSessionTabsByPaneKey(state.unifiedTabsByWorktree[worktreeId]).get(paneKey) ??
    state.unifiedTabsByWorktree[worktreeId]?.find(
      ({ contentType, entityId }) => contentType === 'terminal' && entityId === pane?.tabId
    )
  if (!tab) {
    dismissAgent(paneKey)
    return
  }
  if (tab.contentType === 'terminal' && pane) {
    const leafIds = shownLeafIds(state.terminalLayoutsByTabId[pane.tabId])
    if (leafIds.size > 0 && !leafIds.has(pane.leafId)) {
      // Closing the tab would stop panes this row does not stand for.
      dismissAgent(paneKey)
      return
    }
    if (leafIds.size > 1) {
      closeSplitPane(worktreeId, pane.tabId, pane.leafId, paneKey)
      return
    }
  }
  dispatchWorkspaceTabCommand({
    type: 'close',
    target: { kind: 'tab', worktreeId, tabId: tab.id },
    ...(pane ? { beforeClose: stillAsAsked(worktreeId, pane.tabId, paneKey) } : {})
  })
}

/** The drawn panes; a PTY binding can outlive its pane. */
function shownLeafIds(layout: TerminalLayoutSnapshot | undefined): Set<string> {
  return layout?.root
    ? new Set(collectLayoutLeafIdsInOrder(layout.root))
    : collectTerminalTabLeafIds(layout)
}

/** Asks again when the tab got another program or pane while a question was open. */
function stillAsAsked(worktreeId: string, tabId: string, rowKey: string): () => boolean {
  const askedPtyIds = collectTabPtyIds(useAppStore.getState(), tabId)
  return () => {
    const state = useAppStore.getState()
    const same =
      shownLeafIds(state.terminalLayoutsByTabId[tabId]).size <= 1 &&
      collectTabPtyIds(state, tabId).every((id) => askedPtyIds.includes(id))
    if (!same) {
      closeAgentRow(worktreeId, rowKey)
    }
    return same
  }
}

function closeSplitPane(worktreeId: string, tabId: string, leafId: string, rowKey: string): void {
  const paneKey = `${tabId}:${leafId}`
  guardRunningTerminalClose({
    terminalTabId: tabId,
    leafId,
    worktreeId,
    onClose: () => {
      const state = useAppStore.getState()
      const leafIds = shownLeafIds(state.terminalLayoutsByTabId[tabId])
      if (!leafIds.has(leafId)) {
        return
      }
      if (leafIds.size === 1) {
        // The other panes closed while this one asked; a tab close still asks for a pinned tab.
        closeTerminalTab(tabId, {
          reason: 'user',
          skipRunningProcessConfirm: true,
          beforeClose: stillAsAsked(worktreeId, tabId, rowKey)
        })
        return
      }
      if (!closeMountedTerminalLeaf(tabId, leafId)) {
        closeUnmountedTerminalSplitPane(
          { paneKey, worktreeId, tabId, leafId },
          createTerminalPtyOwnershipIndex(state)
        )
      }
      if (rowKey !== paneKey) {
        dismissAgent(rowKey)
      }
    }
  })
}
