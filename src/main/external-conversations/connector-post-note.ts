// What a bot posts into a conversation from outside its chat, noted in that chat: the person sees it there, and the agent reads it with their next message.
import {
  automationResultNoteBody,
  automationResultNoteClientMessageId,
  automationResultNoteOf,
  makeSentPostNote
} from '#shared/bots/automations/bot-automation-result-note'
import { redactPostText } from '#shared/connectors/connector-post-redaction'
import type { ConnectorSource } from '#shared/connectors/external-conversation-link'
import { slackPlaceOfConversation } from '#shared/connectors/slack-place'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { writeStructuredAgentSessionOrcaNote } from '../native-chat/agent-session-wire/structured-agent-session-orca-note'
import {
  allLinks,
  findLink,
  type ExternalConversationLinkStore
} from './external-conversation-links'
import type { ConversationKey, SentPost } from './external-conversation-types'

type PostNoteStore = ExternalConversationLinkStore & {
  getBots: () => readonly { id: string; name: string }[]
}

let store: PostNoteStore | null = null
export const installConnectorPostNotes = (from: PostNoteStore): void => void (store = from)

/** Writes the posts into the bot's own chat, each once and never into the chat that sent it. It
 *  never throws: the posts are out, and the person's answer must arrive either way. */
export async function notePostsInChat(
  source: ConnectorSource,
  chat: { sessionId: string; bot?: { kind: string; botId: string } },
  posts: readonly SentPost[]
): Promise<void> {
  const host = getStructuredAgentSessionHost()
  const bot = store?.getBots().find(({ id }) => id === chat.bot?.botId)
  const owed = posts.filter((post) => post.botId === bot?.id && post.from !== chat.sessionId)
  if (!host?.deps.store.getConversation(chat.sessionId) || !bot || owed.length === 0) {
    return
  }
  try {
    const { journal } = await host.conversation(chat.sessionId)
    const { items } = await journal.reads.automationResultNotes()
    const noted = new Set(items.map(({ body }) => automationResultNoteOf(body)?.runId))
    for (const { id, text, at, readWith } of owed.filter((p) => p.readWith || !noted.has(p.id))) {
      const note = makeSentPostNote(source, bot.name, id, redactPostText(text), at)
      await writeStructuredAgentSessionOrcaNote(
        host,
        chat.sessionId,
        automationResultNoteClientMessageId(id),
        automationResultNoteBody({ ...note, readWith })
      )
    }
  } catch (error) {
    console.warn('[connectors] could not note a post in its chat', error)
  }
}

/** Call it once the app took the post. A conversation without a chat of its own yet has no place for it. */
export async function noteConnectorPost(key: ConversationKey, post: SentPost): Promise<void> {
  const link = store && findLink(store, key)?.link
  if (link?.bot?.kind === 'bot') {
    await notePostsInChat(key.source, link, [post])
  }
}

/** The same for a post Orca Cloud made in Slack; only a confirmed one has a ref with its message:
 *  `slack:T:C:[thread]:ts`. */
export async function noteSlackPost(ref: string, post: Omit<SentPost, 'id'>): Promise<void> {
  const [source, teamId, channelId, thread, ts] = ref.split(':')
  for (const { link } of store && source === 'slack' && ts ? allLinks(store) : []) {
    const place = link.bot?.botId === post.botId ? slackPlaceOfConversation(link) : null
    if (
      place?.teamId === teamId &&
      place.channelId === channelId &&
      (place.threadTs ?? '') === thread
    ) {
      return noteConnectorPost(link, { ...post, id: ref })
    }
  }
}
