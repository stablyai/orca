import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { agentAttentionTurnAt } from '@/attention/agent-attention-acknowledgement'
import { settleAttentionRemovedBy } from '@/store/slices/workspace-attention/attention-removal-follow-up'
import { removePanesAttention } from '@/store/slices/workspace-attention/subject-attention-transitions'

/** Agents whose current turn a newly arrived mark covers while this window still holds their marker. */
function panesReadSince(state: AppState, before: Readonly<Record<string, number>>): string[] {
  return Object.keys(state.unreadAgentCompletionPanes).filter((paneKey) => {
    const readAt = state.acknowledgedAgentsByPaneKey[paneKey]
    const turn = state.agentStatusByPaneKey.get(paneKey)
    return (
      readAt !== undefined &&
      readAt !== before[paneKey] &&
      turn !== undefined &&
      readAt >= agentAttentionTurnAt(turn)
    )
  })
}

/** A read on another device reaches this window as a mark only; end its marker and banner here too. */
export function startReadElsewhereAttention(): () => void {
  let seen = useAppStore.getState().acknowledgedAgentsByPaneKey
  return subscribeAppStoreKeys(['acknowledgedAgentsByPaneKey'], () => {
    const state = useAppStore.getState()
    const panes = panesReadSince(state, seen)
    seen = state.acknowledgedAgentsByPaneKey
    if (panes.length > 0) {
      settleAttentionRemovedBy(useAppStore.setState, useAppStore.getState, () =>
        useAppStore.setState((s) => removePanesAttention(s, new Set(panes)))
      )
    }
  })
}
