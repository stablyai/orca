import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { useAppStore } from '@/store'
import { resolveChatSplitTab, sameChatSplitReference } from './chat-split-reference'
import { useChatSplitStore } from './chat-split-state'

export function captureChatSplitTabRemoval(tab: Tab): () => void {
  const state = useAppStore.getState()
  const panes = useChatSplitStore
    .getState()
    .snapshot.panes.filter(
      (pane) =>
        pane.reference?.worktreeId === tab.worktreeId &&
        pane.reference.tabId === tab.id &&
        pane.reference.sessionId === tab.entityId &&
        resolveChatSplitTab(state, pane.reference)
    )
  return () => {
    const store = useChatSplitStore.getState()
    for (const pane of panes) {
      const reference = pane.reference
      if (
        reference &&
        useChatSplitStore
          .getState()
          .snapshot.panes.some(
            (current) =>
              current.id === pane.id && sameChatSplitReference(current.reference, reference)
          )
      ) {
        store.removePane(pane.id)
      }
    }
    if (panes.length > 0 && useChatSplitStore.getState().snapshot.enabled) {
      void import('./chat-split-activation').then(({ focusChatSplitPane }) =>
        focusChatSplitPane(useChatSplitStore.getState().snapshot.focusedPane)
      )
    }
  }
}
