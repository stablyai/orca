import { localPluginConversationRecord } from './plugin-conversation-record'
import { PLUGIN_HOST_API } from '../../../../shared/plugins/workers/plugin-host-api'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { bind } from './plugin-host-method-bind'

export const PLUGIN_CONVERSATION_ACTIVITY_HANDLERS = {
  'agent.listConversationActivity': bind(
    PLUGIN_HOST_API['agent.listConversationActivity'],
    async ({ sessionIds }, { services, scope }) => {
      const host = getStructuredAgentSessionHost()
      const ids = [...new Set(sessionIds)]
      const recordOf = (id: string) =>
        localPluginConversationRecord(host, id, services.ownsConversation)
      const allowed = ids.filter((id) => recordOf(id))
      const answer =
        host && allowed.length
          ? await host.deps.journalDatabase.readers
              .database({ kind: 'conversation-activity', sessionIds: allowed })
              .catch(() => null)
          : null
      scope.assertActive()
      const rows = new Map(
        answer?.kind === 'conversation-activity'
          ? answer.rows.map((row) => [row.sessionId, row])
          : []
      )
      return {
        conversations: ids.map((sessionId) => {
          const record = getStructuredAgentSessionHost() === host ? recordOf(sessionId) : null
          const row = record ? rows.get(sessionId) : null
          return {
            sessionId,
            createdAt:
              record && Number.isSafeInteger(record.createdAt) && record.createdAt >= 0
                ? record.createdAt
                : null,
            unread: record ? (services.readConversationUnread?.(sessionId) ?? null) : null,
            lastMessageAt: row?.lastMessageAt ?? null,
            latestReplyRevision: row?.latestReplyRevision ?? null
          }
        })
      }
    }
  )
}
