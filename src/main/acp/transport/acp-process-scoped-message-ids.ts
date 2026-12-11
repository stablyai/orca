import type { SessionNotification } from '../generated/acp-protocol.generated'

/** Scopes provider message ids to one process, because a restarted agent can reuse them. */
export function namespaceAcpMessageIds(
  notification: SessionNotification,
  namespace: string | undefined
): SessionNotification {
  if (!namespace) {
    return notification
  }
  const { update } = notification
  if (
    (update.sessionUpdate === 'agent_message_chunk' ||
      update.sessionUpdate === 'agent_thought_chunk') &&
    update.messageId
  ) {
    return {
      ...notification,
      update: { ...update, messageId: JSON.stringify([namespace, update.messageId]) }
    }
  }
  return notification
}
