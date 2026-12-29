// What a bot posts into a conversation from outside its chat, noted in that chat: the person sees it there, and the agent reads it with their next message.
import {
  automationResultNoteBody,
  automationResultNoteClientMessageId,
  automationResultNoteOf,
  makeSentPostNote
} from '#shared/bots/automations/bot-automation-result-note'
import { redactPostText } from '#shared/connectors/connector-post-redaction'
import { slackPlaceOfConversation } from '#shared/connectors/slack-place'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { writeStructuredAgentSessionOrcaNote } from '../native-chat/agent-session-wire/structured-agent-session-orca-note'
import {
  allLinks,
  findLink,
  type ExternalConversationLinkStore
} from './external-conversation-links'
import { localReplyAccount } from './local-reply-account'
import {
  enqueueLocalFilledReply,
  localReplyJournal,
  waitingPostsAccount
} from '../local-connectors/disconnect-replies'
import { telegramDmOfTopic } from '../telegram/telegram-addressing'
import type { LinkableChat } from './external-conversation-chat-delivery'
import { larkOwnerExternalId } from '../lark/lark-message-text'
import type { ConnectorAsker } from '#shared/connectors/connector-cloud-contract'
import type { ConversationKey } from './external-conversation-types'
import type { ConnectorSource } from '#shared/connectors/external-conversation-link'

type PostNoteStore = ExternalConversationLinkStore & {
  getBots: () => readonly { id: string; name: string }[]
}
/** `id` names the sent message, so it is noted once; `from` is the chat that posted it. */
type SentPost = { id: string; text: string; from?: string }

/** The newest posts a conversation without a chat keeps for it. */
const MAX_WAITING_POSTS = 10
/** A waiting row's id: this many characters of time, then the post's id. */
const WAITING_ID_TIME = 9

let store: PostNoteStore | null = null
export const installConnectorPostNotes = (from: PostNoteStore): void => void (store = from)

async function writeNote(
  source: ConnectorSource,
  chat: Pick<LinkableChat, 'sessionId' | 'bot'>,
  id: string,
  text: string,
  at = Date.now()
): Promise<void> {
  const host = getStructuredAgentSessionHost()
  const bot = store?.getBots().find((entry) => entry.id === chat.bot?.botId)
  if (host && bot) {
    const { journal } = await host.conversation(chat.sessionId)
    const { items } = await journal.reads.automationResultNotes()
    // A retried send names the same message; writing it again would mark it unread.
    if (items.some(({ body }) => automationResultNoteOf(body)?.runId === id)) {
      return
    }
    const body = automationResultNoteBody(makeSentPostNote(source, bot.name, id, text, at))
    const noteId = automationResultNoteClientMessageId(id)
    await writeStructuredAgentSessionOrcaNote(host, chat.sessionId, noteId, body)
  }
}

/** Call it once the app took the post. It never throws: the post is out either way. */
export async function noteConnectorPost(key: ConversationKey, post: SentPost): Promise<void> {
  try {
    const link = store && findLink(store, key)?.link
    const text = redactPostText(post.text)
    if (link && link.sessionId === post.from) {
      return
    }
    // A conversation still in the bot's own Chat gets a chat of its own with its next message.
    await (link && link.bot?.kind !== 'bot-chat'
      ? writeNote(key.source, link, post.id, text)
      : keepWaiting(key, { ...post, text }))
  } catch (error) {
    console.warn('[connectors] could not note a post in its chat', error)
  }
}

async function waitingPosts(account: string, of: (string | null)[]) {
  const rows = await localReplyJournal()?.readOwed(waitingPostsAccount(account), null, 1_000)
  return rows?.filter((row) => of.includes(row.conversation.externalId)) ?? []
}

/** No chat holds the conversation yet: the reply outbox keeps the post, where no sender reads it. */
async function keepWaiting(key: ConversationKey, { id, text, from }: SentPost): Promise<void> {
  const account = localReplyAccount(key)
  if (!account) {
    return
  }
  const waiting = await waitingPosts(account, [key.externalId])
  if (waiting.some((row) => row.deliveryId.slice(WAITING_ID_TIME) === id)) {
    return
  }
  const at = Date.now()
  await enqueueLocalFilledReply(localReplyJournal(), {
    account: waitingPostsAccount(account),
    // Led by the time, so the oldest read first.
    deliveryId: at.toString(36).padStart(WAITING_ID_TIME, '0') + id,
    conversation: key,
    sessionId: from ?? '',
    prose: text,
    filledAt: at
  })
  await localReplyJournal()?.sent(waiting.slice(0, 1 - MAX_WAITING_POSTS))
}

/** A conversation's first message opens this chat: the posts that waited for one go in ahead of it.
 *  A Telegram DM with topics opens a new one for the answer to a post outside any; a Lark post to
 *  someone who never wrote names the person, not their DM. */
export async function noteWaitingPosts(
  key: ConversationKey,
  chat: LinkableChat,
  asker?: ConnectorAsker
): Promise<void> {
  const account = localReplyAccount(key)
  const linked = store && findLink(store, key)?.link.sessionId
  if (!account || chat.bot?.kind !== 'bot' || linked === chat.sessionId) {
    return
  }
  try {
    const dm =
      key.source === 'telegram'
        ? telegramDmOfTopic(key.externalId)
        : key.source === 'lark' && asker?.place?.kind === 'direct_message'
          ? larkOwnerExternalId(key.externalId.split(':')[0], asker.userId)
          : null
    const waiting = await waitingPosts(account, [key.externalId, dm])
    for (const { deliveryId: id, fill } of waiting) {
      await writeNote(
        key.source,
        chat,
        id.slice(WAITING_ID_TIME),
        fill?.prose ?? '',
        fill?.filledAt
      )
    }
    await localReplyJournal()?.sent(waiting)
  } catch (error) {
    console.warn('[connectors] could not note the posts a new chat answers', error)
  }
}

/** The same for a post Orca Cloud made in Slack; only a confirmed one has a ref with its message:
 *  `slack:T:C:[thread]:ts`. */
export async function noteSlackPost(botId: string, ref: string, post: Omit<SentPost, 'id'>) {
  const [source, teamId, channelId, thread, ts] = ref.split(':')
  for (const { link } of store && source === 'slack' && ts ? allLinks(store) : []) {
    const place = link.bot?.botId === botId ? slackPlaceOfConversation(link) : null
    if (
      place &&
      place.teamId === teamId &&
      place.channelId === channelId &&
      (place.threadTs ?? '') === thread
    ) {
      return noteConnectorPost(link, { ...post, id: ref })
    }
  }
}
