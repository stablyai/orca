import { useAppStore } from '@/store'
import { tabActivationPatch } from '@/store/slices/tabs/tabs-focus-actions'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { activateStructuredAgentSessionTabOnOwner } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { isStructuredTab } from '../../../../shared/agent-session/view/structured-agent-session-tab'
import { resolveChatSplitTab, type ChatSplitReference } from './chat-split-reference'
import { createChatSplitCatalogSelector } from './chat-split-catalog'
import { useChatSplitStore } from './chat-split-state'

export function focusChatSplitPane(id: string): void {
  const split = useChatSplitStore.getState()
  if (!split.snapshot.panes.some((pane) => pane.id === id)) {
    return
  }
  if (split.snapshot.focusedPane !== id) {
    split.update({ focusedPane: id, maximizedPane: null })
  }
  const reference = split.snapshot.panes.find((pane) => pane.id === id)?.reference
  if (!reference) {
    return
  }
  const state = useAppStore.getState()
  const tab = resolveChatSplitTab(state, reference)
  if (!tab) {
    return
  }
  const alreadySelected =
    state.activeWorktreeId === tab.worktreeId &&
    state.activeWorkspaceExecutionHostId === reference.executionHostId &&
    state.activeGroupIdByWorktree[tab.worktreeId] === tab.groupId &&
    state.groupsByWorktree[tab.worktreeId]?.some(
      (group) => group.id === tab.groupId && group.activeTabId === tab.id
    )
  if (!alreadySelected) {
    state.setActiveWorktree(tab.worktreeId, reference.executionHostId, {
      skipActivationSpawn: true,
      stateTransition: (current) => ({
        activate: true,
        preferredActiveUnifiedTabId: tab.id,
        patch: tabActivationPatch(current, tab, tab.worktreeId, { preservePreview: true }, false)
      })
    })
  }
  const target = structuredAgentSessionTargetForHost(reference.executionHostId)
  if (isStructuredTab(tab) && target) {
    activateStructuredAgentSessionTabOnOwner(tab.worktreeId, tab.entityId, target, {
      callerOnly: true
    })
  }
}

export function closeChatSplitWorkbench(): void {
  const store = useChatSplitStore.getState()
  store.update({ enabled: false })
  focusChatSplitPane(store.snapshot.focusedPane)
}

export function openChatSplitWorkbench(): void {
  const store = useChatSplitStore.getState()
  if (store.snapshot.panes.every((pane) => !pane.reference)) {
    const state = useAppStore.getState()
    const choices = [...createChatSplitCatalogSelector()(state)]
    const priority = (reference: ChatSplitReference): number =>
      Number(
        reference.worktreeId === state.activeWorktreeId &&
          reference.executionHostId === state.activeWorkspaceExecutionHostId
      ) *
        2 +
      Number(selectActiveTabForWorktree(state, reference.worktreeId)?.id === reference.tabId)
    choices.sort((a, b) => priority(b.reference) - priority(a.reference))
    const references: ChatSplitReference[] = []
    for (const choice of choices) {
      if (
        !references.some(
          (reference) =>
            reference.worktreeId === choice.reference.worktreeId &&
            reference.executionHostId === choice.reference.executionHostId
        )
      ) {
        references.push(choice.reference)
      }
      if (references.length === 4) {
        break
      }
    }
    if (references.length > 0) {
      store.setPaneCount(Math.max(2, references.length))
      for (const [index, pane] of useChatSplitStore.getState().snapshot.panes.entries()) {
        store.setPane(pane.id, references[index] ?? null)
      }
    }
  }
  useAppStore.getState().setActiveView('terminal')
  focusChatSplitPane(useChatSplitStore.getState().snapshot.focusedPane)
  store.update({ enabled: true })
}
