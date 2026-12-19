import { useAppStore } from '@/store/index'
import { createWorkspaceTabCloseCommands } from '@/lib/workspace/tabs/close/workspace-tab-close-commands'
import { getStructuredAgentSessionTabsByPaneKey } from '@/components/native-chat/session/status/structured-agent-session-tabs'
import { closeMountedTerminalLeaf } from '@/components/terminal-pane/layout/close/mounted-terminal-leaf-close-registry'
import { resolveLeafCloseCopyKind } from '@/components/terminal/tab-lifecycle/terminal-close-copy-kind'
import { probePtyRunningWork } from '@/components/terminal/tab-lifecycle/pty-running-work-probe'
import { RUNNING_CLOSE_PROBE_TIMEOUT_MS } from '@/components/terminal/tab-lifecycle/terminal-close-ptys'
import { useRunningTerminalCloseConfirmStore } from '@/store/slices/tabs/closing/running-terminal-close-confirm'
import { createTerminalPtyOwnershipIndex } from '@/store/terminals/retirement/terminal-pty-ownership-index'
import { closeTerminalTab } from '@/components/terminal/tab-lifecycle/terminal-tab-actions'
import {
  closeUnmountedTerminalSplitPane,
  collectTerminalTabLeafIds
} from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-unmounted-split-close'
import { parsePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'

/** Closes the chat, tab or split pane behind an agent row; a row with nothing behind it is only dismissed. */
export function closeAgentRow(worktreeId: string, paneKey: string): void {
  const state = useAppStore.getState()
  const groupTabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  const closeTab = (unifiedTabId: string): void =>
    createWorkspaceTabCloseCommands({ worktreeId, groupTabs }).closeItem(unifiedTabId)

  const chat = getStructuredAgentSessionTabsByPaneKey(state.unifiedTabsByWorktree).get(paneKey)
  if (chat?.worktreeId === worktreeId) {
    closeTab(chat.id)
    return
  }
  const pane = parsePaneKey(paneKey)
  const terminal = pane
    ? groupTabs.find((tab) => tab.contentType === 'terminal' && tab.entityId === pane.tabId)
    : undefined
  if (!pane || !terminal) {
    state.dropAgentStatus(paneKey)
    return
  }
  const layout = state.terminalLayoutsByTabId[pane.tabId]
  const leafIds = collectTerminalTabLeafIds(layout)
  if (leafIds.size === 0 || (leafIds.size === 1 && leafIds.has(pane.leafId))) {
    closeTab(terminal.id)
    return
  }
  // Closing the whole tab would kill sibling panes the row does not stand for.
  if (!leafIds.has(pane.leafId)) {
    state.dropAgentStatus(paneKey)
    return
  }
  closeSplitPaneWithConsent(
    worktreeId,
    pane.tabId,
    pane.leafId,
    layout?.ptyIdsByLeafId?.[pane.leafId]
  )
}

function closeSplitPaneWithConsent(
  worktreeId: string,
  tabId: string,
  leafId: string,
  ptyId: string | undefined
): void {
  const close = (): void => {
    const liveLeafIds = collectTerminalTabLeafIds(
      useAppStore.getState().terminalLayoutsByTabId[tabId]
    )
    if (!liveLeafIds.has(leafId)) {
      return
    }
    // A sibling closed while we asked; a plain tab close keeps the pinned-tab prompt.
    if (liveLeafIds.size === 1) {
      closeTerminalTab(tabId, { reason: 'user', skipRunningProcessConfirm: true })
      return
    }
    if (closeMountedTerminalLeaf(tabId, leafId)) {
      return
    }
    const ownershipIndex = createTerminalPtyOwnershipIndex(useAppStore.getState())
    closeUnmountedTerminalSplitPane(
      { paneKey: `${tabId}:${leafId}`, worktreeId, tabId, leafId },
      ownershipIndex
    )
  }
  const skipConfirm = (): boolean =>
    useAppStore.getState().settings?.skipCloseTerminalWithRunningProcessConfirm === true
  if (!ptyId || skipConfirm()) {
    close()
    return
  }
  const confirm = (): void =>
    useRunningTerminalCloseConfirmStore.getState().requestRunningTerminalCloseConfirm({
      terminalTabId: tabId,
      worktreeId,
      copyKind: resolveLeafCloseCopyKind(tabId, leafId),
      onConfirm: close
    })
  void probePtyRunningWork([ptyId], { timeoutMs: RUNNING_CLOSE_PROBE_TIMEOUT_MS })
    .then((probes) => {
      if (probes[0]?.verdict === 'exited' || skipConfirm()) {
        close()
        return
      }
      confirm()
    })
    // A failed check must not drop the click silently or kill work unasked.
    .catch(confirm)
}
