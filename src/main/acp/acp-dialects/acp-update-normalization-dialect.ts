import type {
  ContentBlock,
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
  /** Empty reasoning fields can accompany each answer delta without starting a new message. */
  isPlaceholderThought?(update: SessionUpdate): boolean
  /** Normalize before reading tools: rawOutput.stdout and rawOutput.exitCode. */
  normalizeToolUpdate?(update: ToolCallUpdate): ToolCallUpdate
  /** Replaces an option's own label when it misstates what the agent remembers. */
  permissionOptionLabel?(option: PermissionOption, toolCall: ToolCallUpdate): string | undefined
  /** Text in a permission request's content says why the agent asks, so its card shows it. */
  permissionContentIsReason?: true
}

// Entities, as chats read a backslash before a bracket as math. The leading space keeps a "!" before
// the link from turning it into an image.
const markdownLink = (name: string, uri: string): string =>
  ` [${name.replace(/[\\`*[\]<&]/g, (char) => `&#${char.charCodeAt(0)};`)}](<${uri.replace(/[\s<>\\]/g, encodeURIComponent)}>)`

const plainLink = (name: string, uri: string): string => (name === uri ? uri : `${name} (${uri})`)

/** A linked or embedded resource as text, since rows show only text and images. */
function resourceText(content: ContentBlock, link: typeof plainLink): string | undefined {
  if (content.type === 'resource_link') {
    return link(content.title || content.name, content.uri)
  }
  if (content.type === 'resource') {
    const { text, uri } = content.resource
    return typeof text === 'string' ? text : link(uri, uri)
  }
  return undefined
}

function withResourceText(update: SessionUpdate): SessionUpdate {
  if (
    update.sessionUpdate === 'agent_message_chunk' ||
    update.sessionUpdate === 'agent_thought_chunk'
  ) {
    const text = resourceText(update.content, markdownLink)
    const paragraph = update.content.type === 'resource' ? '\n\n' : ''
    return text === undefined
      ? update
      : { ...update, content: { type: 'text', text: `${paragraph}${text}${paragraph}` } }
  }
  if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
    const content = update.content?.map((block) => {
      const text = block.type === 'content' ? resourceText(block.content, plainLink) : undefined
      return text === undefined
        ? block
        : { type: 'content' as const, content: { type: 'text' as const, text } }
    })
    return content ? { ...update, content } : update
  }
  return update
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
  const update = withResourceText(event.notification.update)
  const notification = { ...event.notification, update }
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
