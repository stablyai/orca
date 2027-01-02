import type {
  ContentBlock,
  PermissionOption,
  SessionNotification,
  SessionUpdate,
  ToolCallUpdate
} from '../generated/acp-protocol.generated'
import { readAcpSessionEvent } from '../protocol/acp-session-events'
import { fencedCode } from '#shared/markdown/fenced-code'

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

const entity = (char: string): string => `&#${char.charCodeAt(0)};`

// Entities, as chats read a backslash before a bracket as math. The leading space keeps a "!" before
// the link from turning it into an image.
const markdownLink = (name: string, uri: string): string =>
  ` [${name.replace(/\s+/g, ' ').replace(/[\\`*_~$[\]<&]/g, entity)}](<${uri.replace(/[\s<>\\]/g, encodeURIComponent).replaceAll('&', entity)}>)`

const plainLink = (name: string, uri: string): string => (name === uri ? uri : `${name} (${uri})`)

/** A linked or embedded resource as text, since rows show only text and images. */
export function resourceText(content: ContentBlock, link = plainLink): string | undefined {
  if (content.type === 'resource_link') {
    return link(content.title || content.name || content.uri, content.uri)
  }
  if (content.type === 'resource') {
    const { text, uri } = content.resource
    return typeof text === 'string' ? text : link(uri, uri)
  }
  return undefined
}

function withMessageResourceText(update: SessionUpdate): SessionUpdate {
  if (
    update.sessionUpdate === 'agent_message_chunk' ||
    update.sessionUpdate === 'agent_thought_chunk'
  ) {
    const { content } = update
    const text = resourceText(content, markdownLink)
    if (text === undefined) {
      return update
    }
    if (content.type !== 'resource') {
      return { ...update, content: { type: 'text', text } }
    }
    // Fenced, so an embedded file keeps its layout and can't swallow the reply after it.
    const shown =
      'text' in content.resource
        ? fencedCode(text, /\.(\w+)$/.exec(content.resource.uri)?.[1])
        : text
    return { ...update, content: { type: 'text', text: `\n\n${shown}\n\n` } }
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
  const update = withMessageResourceText(event.notification.update)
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
