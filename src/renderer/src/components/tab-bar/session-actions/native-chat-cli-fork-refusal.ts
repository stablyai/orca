import { useCallback, useSyncExternalStore } from 'react'
import type { ExecutionHostScope } from '#shared/execution-host/execution-host'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'

function statusFeedOf(hostScope: ExecutionHostScope | null) {
  const target = hostScope ? structuredAgentSessionTargetForHost(hostScope) : null
  return target ? getStructuredAgentSessionStatusFeed(target) : null
}

/** Whether no terminal may have a copy of the chat: a bot's or worker's, or one whose status has not
 *  arrived to tell. */
export function chatRefusesTerminalCopy(
  hostScope: ExecutionHostScope | null,
  sessionId: string
): boolean {
  const status = statusFeedOf(hostScope)?.getSnapshot().get(sessionId)
  return !status || status.noTerminalCopy === true
}

export function useChatRefusesTerminalCopy(
  hostScope: ExecutionHostScope | null,
  sessionId: string
): boolean {
  const subscribe = useCallback(
    (listener: () => void) =>
      statusFeedOf(hostScope)?.subscribeSession(sessionId, listener) ?? (() => {}),
    [hostScope, sessionId]
  )
  return useSyncExternalStore(subscribe, () => chatRefusesTerminalCopy(hostScope, sessionId))
}
