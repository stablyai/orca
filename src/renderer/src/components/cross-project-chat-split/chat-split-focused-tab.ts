import { useAppStore } from '@/store'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { resolveChatSplitTab } from './chat-split-reference'
import { useChatSplitStore } from './chat-split-state'

export function focusedChatSplitTab() {
  const state = useAppStore.getState()
  const split = useChatSplitStore.getState().snapshot
  if (!split.enabled || state.activeView !== 'terminal') {
    return undefined
  }
  const reference = split.panes.find((pane) => pane.id === split.focusedPane)?.reference
  const tab = reference ? resolveChatSplitTab(state, reference) : null
  return tab && typeof state.structuredChatSleptAtByPaneKey[chatPaneKey(tab.entityId)] !== 'number'
    ? tab
    : null
}
