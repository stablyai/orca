import type {
  PermissionOption,
  SessionNotification,
  SessionUpdate,
  ToolCallUpdate
} from '../generated/acp-protocol.generated'
import { readAcpSessionEvent } from '../protocol/acp-session-events'

/** How an agent's updates and permission options are read before they become rows. */
export type AcpUpdateNormalization = {
  /** The id whose row a message chunk belongs to, when the agent gives one message several. It reads
   *  the agent's own ids, also behind a relay continuation's tag, and is applied once. */
  messageRowId?(messageId: string): string
  /** The update is the agent program's own notice, so it opens no turn. */
  opensNoTurn?(update: SessionUpdate): boolean
  /** Empty reasoning fields can accompany each answer delta without starting a new message. */
  isPlaceholderThought?(update: SessionUpdate): boolean
  /** Normalize before reading tools: rawOutput.stdout and rawOutput.exitCode. */
  normalizeToolUpdate?(update: ToolCallUpdate): ToolCallUpdate
  /** An update's text content continues the call's output instead of replacing it. */
  toolContentAppends?(update: ToolCallUpdate): boolean
  /** Replaces an option's own label when it misstates what the agent remembers. */
  permissionOptionLabel?(option: PermissionOption, toolCall: ToolCallUpdate): string | undefined
  /** Text in a permission request's content says why the agent asks, so its card shows it. */
  permissionContentIsReason?: true
}

/** A known session update's notification, its message chunk named by the row the dialect keys it to. */
export function acpRowNotification(
  params: unknown,
  dialect: AcpUpdateNormalization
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
    return notification
  }
  const messageId = dialect.messageRowId(update.messageId)
  return messageId === update.messageId
    ? notification
    : { ...notification, update: { ...update, messageId } }
}
