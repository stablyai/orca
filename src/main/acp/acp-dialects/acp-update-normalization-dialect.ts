import type {
  PermissionOption,
  SessionNotification,
  ToolCallUpdate
} from '../generated/acp-protocol.generated'
import { readAcpSessionEvent } from '../protocol/acp-session-events'

/** How an agent's updates and permission options are read before they become rows. */
export type AcpUpdateNormalization = {
  /** Message ids can repeat in a new process reopening the same provider session. */
  processScopedMessageIds?: true
  /** The id whose row a message chunk belongs to, when the agent gives one message several. It reads
   *  the agent's own ids, also behind a relay continuation's tag, and is applied once. */
  messageRowId?(messageId: string): string
  /** Normalize before reading tools: rawOutput.stdout and rawOutput.exitCode. */
  normalizeToolUpdate?(update: ToolCallUpdate): ToolCallUpdate
  /** Replaces an option's own label when it misstates what the agent remembers. */
  permissionOptionLabel?(option: PermissionOption): string | undefined
}

/** A known session update's notification, its message chunk named by the row the dialect keys it to. */
export function acpRowNotification(
  params: unknown,
  dialect: AcpUpdateNormalization,
  messageIdNamespace?: string
): SessionNotification | undefined {
  const event = readAcpSessionEvent(params)
  if (event?.kind !== 'known') {
    return undefined
  }
  const { notification } = event
  const { update } = notification
  if (
    !dialect.messageRowId ||
    (update.sessionUpdate !== 'agent_message_chunk' &&
      update.sessionUpdate !== 'agent_thought_chunk') ||
    !update.messageId
  ) {
    return namespaceAcpMessageIds(notification, messageIdNamespace)
  }
  const messageId = dialect.messageRowId(update.messageId)
  return namespaceAcpMessageIds(
    messageId === update.messageId
      ? notification
      : { ...notification, update: { ...update, messageId } },
    messageIdNamespace
  )
}

function namespaceAcpMessageIds(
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
