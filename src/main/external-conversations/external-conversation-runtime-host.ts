// The runtime's own chats, bots and workers, as the conversation seam reaches them.
import type { AgentChildWorkRecord } from '../../shared/agent-status/child-work/agent-status-child-work'
import { summarizeLiveBackgroundWork } from '../../shared/agent-status/child-work/agent-background-work'
import { runtimeBotConversations } from '../bots/chats/bot-conversations'
import { showBotSessionTab } from '../bots/chats/bot-session-tab-show'
import { botOfSession } from '../bots/chats/bot-session-tabs'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { runtimeChatHost } from './external-conversation-chat'
import type { ExternalConversationHost } from './external-conversation-host'

/** Live top-level Claude background commands and subagents, excluding monitors and worker commands. */
export function countClaudeBackgroundTasks(records: readonly AgentChildWorkRecord[]): number {
  return summarizeLiveBackgroundWork(records).count
}

export function runtimeConversationHost(runtime: OrcaRuntimeService): ExternalConversationHost {
  return {
    chat: runtimeChatHost(runtime),
    bots: runtimeBotConversations(runtime),
    prepareBotChatTab: (botId, sessionId) => {
      const before = getStructuredAgentSessionHost()
      if (before?.tabs.isSessionTabVisible(sessionId)) {
        return
      }
      const openedAt = before?.deps.store.getRecord(sessionId)?.reopenedAt
      return async () => {
        const host = getStructuredAgentSessionHost()
        if (
          !host?.deps.store.isSessionInBackground(sessionId) ||
          (before &&
            (before !== host || host.deps.store.getRecord(sessionId)?.reopenedAt !== openedAt))
        ) {
          return
        }
        const bot = botOfSession(runtime.bots, sessionId, host)
        if (bot?.id === botId) {
          await showBotSessionTab(runtime.parts.chats, bot, sessionId)
        }
      }
    },
    // Only workers a turn its thread woke started show there; others stay in Orca.
    workers: {
      read: async (sessionIds) => {
        const { readConnectorWorkerActivity } =
          await import('../runtime/rpc/methods/orchestration/worker/connector-worker-activity')
        return readConnectorWorkerActivity(runtime, sessionIds)
      },
      readTasks: (sessionIds) => {
        const host = getStructuredAgentSessionHost()
        return new Map(sessionIds.map((id) => [id, host?.reads.readBackgroundWork(id).count ?? 0]))
      }
    }
  }
}
