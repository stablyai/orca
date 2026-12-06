import type { AppState } from '@/store/types'
import { useAppStore } from '@/store'
import { isStructuredTab } from '../../../../shared/agent-session/view/structured-agent-session-tab'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import {
  resolveChatSplitTab,
  type ChatSplitReference,
  type ChatSplitSnapshot
} from './chat-split-reference'
import { focusChatSplitPane } from './chat-split-activation'
import { useChatSplitStore } from './chat-split-state'

export function resolveChatSplitReference(
  state: AppState,
  worktreeId: string,
  tabId: string
): ChatSplitReference | null {
  const tab = state.unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.id === tabId)
  if (!tab || !isStructuredTab(tab)) {
    return null
  }
  const executionHostId = structuredAgentSessionOwnerForTab(state, tab)
  if (!executionHostId) {
    return null
  }
  const reference = { worktreeId, tabId, sessionId: tab.entityId, executionHostId }
  return resolveChatSplitTab(state, reference) ? reference : null
}

export function chatSplitNeedsReplacement(
  split: ChatSplitSnapshot,
  reference: ChatSplitReference
): boolean {
  return (
    split.panes.length === 4 &&
    split.panes.every(
      (pane) =>
        pane.reference &&
        (pane.reference.worktreeId !== reference.worktreeId ||
          pane.reference.executionHostId !== reference.executionHostId)
    )
  )
}

export function placeChatInWorkbench(reference: ChatSplitReference, paneId?: string): boolean {
  if (!resolveChatSplitTab(useAppStore.getState(), reference)) {
    return false
  }
  const store = useChatSplitStore.getState()
  const id = store.placeChat(reference, paneId)
  if (!id) {
    return false
  }
  store.update({ maximizedPane: null, focusedPane: id })
  useAppStore.getState().setActiveView('terminal')
  focusChatSplitPane(id)
  store.update({ enabled: true })
  return true
}

export function openChatSplitPaneInProject(id: string): void {
  const store = useChatSplitStore.getState()
  const reference = store.snapshot.panes.find((pane) => pane.id === id)?.reference
  if (!reference || !resolveChatSplitTab(useAppStore.getState(), reference)) {
    return
  }
  store.update({ enabled: false, focusedPane: id })
  useAppStore.getState().setActiveView('terminal')
  focusChatSplitPane(id)
}
