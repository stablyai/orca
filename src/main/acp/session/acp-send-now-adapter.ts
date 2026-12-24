import type { StructuredAgentSessionAdapter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { acpSendNowId, sendAcpMessageNow } from '../turns/acp-send-now'
import type { AcpStructuredChildren } from './children/acp-structured-child-lifecycle'

export function acpDeliverNowOf(
  children: () => AcpStructuredChildren
): NonNullable<StructuredAgentSessionAdapter['deliverNow']> {
  const turns = (id: string) => children().sessions.get(id)?.turns
  return {
    waiting: (id) => {
      const current = turns(id)
      return new Set(current ? [acpSendNowId(current) ?? []].flat() : [])
    },
    send: async ({ sessionId, clientMessageId }) => {
      const current = turns(sessionId)
      return current ? sendAcpMessageNow(current, clientMessageId) : false
    }
  }
}
