import { useCallback, useMemo, useSyncExternalStore } from 'react'
import type { DashboardAgentRow } from '@/components/dashboard/rows/dashboard-agent-row'
import { getStructuredAgentSessionTabsByPaneKey } from '@/components/native-chat/session/status/structured-agent-session-tabs'
import {
  structuredAgentSessionOwnerForTab,
  structuredAgentSessionTargetForHost
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import { chatRequest } from './hover-agent-lines'

/** The question or approval a chat waits on, read from its host's status; null for a terminal. */
export function useChatRequest(row: DashboardAgentRow): string | null {
  const tab = useAppStateValue((s) =>
    getStructuredAgentSessionTabsByPaneKey(s.unifiedTabsByWorktree).get(row.paneKey)
  )
  const owner = useAppStateValue((s) => (tab ? structuredAgentSessionOwnerForTab(s, tab) : null))
  const feed = useMemo(() => {
    const target = structuredAgentSessionTargetForHost(owner)
    return target && getStructuredAgentSessionStatusFeed(target)
  }, [owner])
  const sessionId = tab?.entityId
  // Not activated here: the app keeps every open chat's host feed running.
  const subscribe = useCallback(
    (listener: () => void) =>
      feed && sessionId ? feed.subscribeSession(sessionId, listener) : () => {},
    [feed, sessionId]
  )
  return useSyncExternalStore(subscribe, () =>
    feed && sessionId ? chatRequest(feed.getSnapshot().get(sessionId)) : null
  )
}
