import type { Bot } from '#shared/bot-types'
import type {
  ConnectorAsker,
  ConnectorContextItem
} from '#shared/connectors/connector-cloud-contract'
import type { ChatIncoming } from '#shared/plugins/workers/plugin-chat-protocol'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import {
  deliveryNote,
  FORWARDED_NOTE,
  WORDLESS_MENTION_NOTE
} from '../../connector-cloud/connector-delivery-notes'
import { formatInboundPromptWithAttachments } from '../../external-conversations/connector-inbound-attachments'
import type { ConnectorStartInput } from '../../external-conversations/external-conversation-types'
import { localReplyAccount } from '../../external-conversations/local-connector-replies'
import { localConnectorContextItem } from '../../local-connectors/admission'
import type { SenderRole } from '../../local-connectors/sender-role'
import type { ChatAppFiles } from './chat-app-files'
import { forwardedContext } from './chat-app-forwards'
import type { ChatAppInboxAccount } from './chat-app-inbox'
import { tagNote, withoutAgentTags, type NameOf } from './chat-app-tags'

const QUOTE_MAX_CHARS = 8_000

type Sender = ChatIncoming['sender']
export type Heard = Pick<ChatIncoming, 'id' | 'sender' | 'text' | 'sentAt'>
/** A message that somebody may ask, and what the assistant is told with it. */
export type Asked = {
  account: ChatAppInboxAccount
  bot: Bot
  message: ChatIncoming
  /** What the message is about: the one it answers, or the start of its thread. */
  quoted: ChatIncoming['replyTo']
  /** The start of the thread, when the message answers another one of it. */
  opening: ChatIncoming['threadStart']
  text: string
  isGroup: boolean
  earlier: Heard[]
  /** In a group: the assistant is in this conversation already. */
  ongoing: boolean
  /** The app could not tell what was said before. */
  isCut?: true
  role: SenderRole
}

type AccessOf = (author?: Partial<Sender>) => { noAccess?: true }

/** The words of the message that this one is about, with its files. */
function aboutText(about: ChatIncoming['replyTo'], fileLines: string[] = []): string {
  return formatInboundPromptWithAttachments(
    [sliceAtCodeUnitLimit(about?.text?.trim() ?? '', QUOTE_MAX_CHARS)],
    fileLines
  )
}

function saidBefore(
  said: readonly { sender?: Partial<Sender>; text: string }[],
  me: string,
  access: AccessOf
): ConnectorContextItem[] {
  return said.map(({ sender: author, text }) =>
    author?.id === me
      ? { kind: 'bot', ...(author.name ? { name: author.name } : {}), text }
      : localConnectorContextItem(
          { userId: author?.id ?? '', name: author?.name, text },
          access(author).noAccess ? null : 'member'
        )
  )
}

function quotedContext(
  author: Partial<Sender> | undefined,
  text: string,
  access: AccessOf
): ConnectorContextItem {
  return {
    kind: 'quoted',
    ...(author?.name ? { name: author.name } : {}),
    ...access(author),
    text
  }
}

/** What the assistant gets of a message. */
export function startInputOf(
  asked: Asked,
  key: { source: 'plugin'; externalId: string },
  /** `nameOf`: of somebody whom the app may tag there; left out if it tags nobody. */
  { access, nameOf }: { access: AccessOf; nameOf?: NameOf },
  files?: ChatAppFiles
): ConnectorStartInput {
  const { account, bot, message, quoted, opening, isGroup, earlier, role } = asked
  const hasForwarded = Boolean(message.forwarded?.length)
  const text = formatInboundPromptWithAttachments(
    [asked.text || (hasForwarded ? 'Forwarded message.' : '')],
    files?.lines[0] ?? []
  )
  const { chat, sender } = message
  const quote = aboutText(quoted, files?.lines[1])
  const first = aboutText(opening, files?.lines[2])
  const before = earlier.filter(
    ({ id }) => (!quote || id !== quoted?.id) && (!first || id !== opening?.id)
  )
  const context: ConnectorContextItem[] = [
    ...saidBefore(
      [...(first ? [{ sender: opening?.sender, text: first }] : []), ...before],
      account.me,
      access
    ),
    ...(asked.isCut ? [{ kind: 'unreadable' as const }] : []),
    ...(quote ? [quotedContext(quoted?.sender, quote, access)] : []),
    ...forwardedContext(message)
  ]
  const asker: ConnectorAsker = {
    userId: sender.id,
    ...(sender.name ? { name: sender.name } : {}),
    role,
    ...(sender.bot ? { app: true as const } : {}),
    appName: account.appName,
    place: {
      kind: isGroup ? 'group_message' : 'direct_message',
      id: chat.name || chat.id
    },
    text,
    context
  }
  const mentioned = isGroup && message.addressed === 'me'
  const people = [sender, quoted?.sender, opening?.sender, ...before.map((item) => item.sender)]
  // In a chat of two every answer is seen.
  const tags = isGroup && nameOf ? tagNote(people, nameOf) : null
  const about = hasForwarded
    ? FORWARDED_NOTE
    : !text && context.length > 0
      ? WORDLESS_MENTION_NOTE
      : deliveryNote({ mentioned, ...(text ? {} : { bareMention: true }), asker }, [], null).note
  const note = [about, tags].filter(Boolean).join('\n\n')
  return {
    agent: bot.agent,
    target: { kind: 'bot', botId: bot.id },
    prompt: text,
    asker: { ...asker, ...(note ? { note } : {}) },
    ...(files ? { images: files.images } : {}),
    ...(hasForwarded || !asked.text ? { notAnAnswer: true as const } : {}),
    reply: { account: localReplyAccount(key)!, bindingId: account.binding }
  }
}

/** `isLinked`: the chat has read the start of its thread already. */
export function aboutWhat(
  { replyTo, threadStart, forwarded = [] }: ChatIncoming,
  isLinked: boolean
) {
  const start = isLinked ? undefined : threadStart
  const isSame = replyTo?.id === start?.id
  const quoted =
    isSame && start
      ? {
          ...start,
          sender: start.sender ?? replyTo?.sender,
          text: start.text ?? replyTo?.text,
          files: start.files ?? replyTo?.files
        }
      : (replyTo ?? start)
  const plain = <Q extends { text?: string }>(quote: Q | undefined) =>
    quote?.text ? { ...quote, text: withoutAgentTags(quote.text) } : quote
  return {
    quoted: plain(quoted),
    opening: isSame || !replyTo ? undefined : plain(start),
    hasWords: [quoted, start, ...forwarded].some(
      (words) => words?.text?.trim() || words?.files?.length
    )
  }
}
