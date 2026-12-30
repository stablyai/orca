import { useCallback, useMemo } from 'react'
import { useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import { getWorktreeExecutionHostId } from '#shared/execution-host/execution-host'
import type { SidebarThread } from '../thread-record'

/** Whether a failed chat stopped at its usage limit; its status row says only that it failed. */
export function useChatHitUsageLimit(thread: SidebarThread, failed: boolean): boolean {
  const sessionId = failed ? chatPaneKeySessionId(thread.paneKey) : null
  const hostId = getWorktreeExecutionHostId(thread.worktree, thread.repo ?? undefined)
  const feed = useMemo(() => {
    const target = sessionId ? structuredAgentSessionTargetForHost(hostId) : null
    return target && getStructuredAgentSessionStatusFeed(target)
  }, [hostId, sessionId])
  // Not activated here: the app keeps every open chat's host feed running.
  const subscribe = useCallback(
    (listener: () => void) =>
      feed && sessionId ? feed.subscribeSession(sessionId, listener) : () => {},
    [feed, sessionId]
  )
  return useAppViewExternalStore(subscribe, () =>
    Boolean(feed && sessionId && feed.getSnapshot().get(sessionId)?.usageLimitContinue)
  )
}
