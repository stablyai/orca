import { useAppStore } from '@/store'
import { latestAgentTurnTimestamp } from '@/store/slices/ui/ui-slice-agent-notification-acknowledgement'
import type {
  AgentListPublication,
  AgentPaneActivityChange
} from '../../../../../shared/agent-status/presentation/agent-list-status'
import { clearActivityThread } from '../thread-list/activity-clear-completed'
import { publishAgentListNow, readPublishedAgentPaneThreads } from './agent-list-verdict-publisher'

/** Applies a paired client's change with the same actions as the Agents list row, then answers with the list it leaves. */
export function applyPairedClientActivityChange(
  change: AgentPaneActivityChange
): Promise<AgentListPublication> {
  const state = useAppStore.getState()
  const threads = readPublishedAgentPaneThreads()
  // Unhydrated maps are empty, and main would persist them over the saved ones.
  if (!state.persistedUIReady || !threads) {
    throw new Error('agent_activity_not_ready')
  }
  const upTo = change.upToTimestamp
  const latestByPane = new Map(threads.map((thread) => [thread.paneKey, thread.latestTimestamp]))
  const paneKeys =
    upTo === undefined
      ? change.paneKeys
      : change.paneKeys.filter((paneKey) => {
          const liveEntry = state.agentStatusByPaneKey.get(paneKey)
          const latest = Math.max(
            latestByPane.get(paneKey) ?? 0,
            liveEntry ? latestAgentTurnTimestamp(liveEntry) : 0
          )
          return latest <= upTo
        })
  if (change.kind === 'read') {
    if (paneKeys.length > 0) {
      state.acknowledgeAgents(paneKeys, undefined, 'explicit')
    }
  } else if (change.kind === 'unread') {
    if (paneKeys.length > 0) {
      state.unacknowledgeAgents(paneKeys)
    }
  } else {
    const selected = new Set(paneKeys)
    let cleared = 0
    for (const thread of threads) {
      if (selected.has(thread.paneKey) && clearActivityThread(thread, upTo)) {
        cleared += 1
      }
    }
    // Answering success would let the phone drop its guess and show the row again with no word why.
    if (cleared === 0) {
      throw new Error('agent_activity_not_clearable')
    }
  }
  return publishAgentListNow()
}
