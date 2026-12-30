import { useCallback, useSyncExternalStore } from 'react'
import type { ExecutionHostScope } from '#shared/execution-host/execution-host'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'

function statusFeedOf(hostScope: ExecutionHostScope | null) {
  const target = hostScope ? structuredAgentSessionTargetForHost(hostScope) : null
  return target ? getStructuredAgentSessionStatusFeed(target) : null
}

/** Whether the chat's host lets no terminal have a copy of it: a bot's or worker's chat. */
export function chatRefusesTerminalCopy(
  hostScope: ExecutionHostScope | null,
  sessionId: string
): boolean {
  return statusFeedOf(hostScope)?.getSnapshot().get(sessionId)?.noTerminalCopy === true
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
