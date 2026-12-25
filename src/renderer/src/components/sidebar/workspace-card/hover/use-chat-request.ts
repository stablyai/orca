import { useCallback, useMemo, useSyncExternalStore } from 'react'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import { getStructuredAgentSessionTabsByPaneKey } from '@/components/native-chat/session/status/structured-agent-session-tabs'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import {
  structuredAgentSessionOwnerForTab,
  structuredAgentSessionTargetForHost
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { chatRequest } from './hover-agent-lines'

/** The question or approval a chat waits on, read from the status of the host that owns its tab; null for a terminal. */
export function useChatRequest(row: DashboardAgentRow): string | null {
  const tab = useAppStoreKey('unifiedTabsByWorktree', (tabs) =>
    getStructuredAgentSessionTabsByPaneKey(tabs).get(row.paneKey)
  )
  const owner = useAppStoreFields(workspaceOwnerKeys, (state) =>
    tab ? structuredAgentSessionOwnerForTab(state, tab) : null
  )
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
