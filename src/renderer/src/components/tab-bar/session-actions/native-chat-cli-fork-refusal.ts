import { useCallback, useSyncExternalStore } from 'react'
import type { ExecutionHostScope } from '#shared/execution-host/execution-host'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { isBotPage } from '@/lib/bots/workspaces/bot-workspace'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useAppStore } from '@/store/index'

function statusFeedOf(hostScope: ExecutionHostScope | null) {
  const target = hostScope ? structuredAgentSessionTargetForHost(hostScope) : null
  return target ? getStructuredAgentSessionStatusFeed(target) : null
}

/** What this client can tell by itself, for a host too old to say. */
export function isKnownBotOrWorkerChat(workspaceId: string, sessionId: string): boolean {
  const row = useAppStore.getState().agentStatusByPaneKey.get(chatPaneKey(sessionId))
  return row?.orchestration !== undefined || isBotPage(workspaceId)
}

/** Whether no terminal may have a copy of the chat: a bot's or worker's, or one whose status has not
 *  arrived to tell. */
export function chatRefusesTerminalCopy(
  hostScope: ExecutionHostScope | null,
  workspaceId: string,
  sessionId: string
): boolean {
  const status = statusFeedOf(hostScope)?.getSnapshot().get(sessionId)
  return !status || (status.noTerminalCopy ?? isKnownBotOrWorkerChat(workspaceId, sessionId))
}

export function useChatRefusesTerminalCopy(
  hostScope: ExecutionHostScope | null,
  workspaceId: string,
  sessionId: string
): boolean {
  const subscribe = useCallback(
    (listener: () => void) =>
      statusFeedOf(hostScope)?.subscribeSession(sessionId, listener) ?? (() => {}),
    [hostScope, sessionId]
  )
  return useSyncExternalStore(subscribe, () =>
    chatRefusesTerminalCopy(hostScope, workspaceId, sessionId)
  )
}
