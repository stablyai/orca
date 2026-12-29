// Gives a private chat's automatically named topics their Orca chat's title.
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { watchChatNames } from '../external-conversations/external-conversation-chat'
import { redactPostText } from '#shared/connectors/connector-post-redaction'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import {
  parseTelegramConversationExternalId,
  telegramConversationExternalId
} from './telegram-addressing'
import { TelegramApiError, type TelegramMessage } from './telegram-api-types'
import type { TelegramBotApiClient } from './telegram-bot-api'

const MAX_TOPIC_NAME_LENGTH = 128
const RENAME_TIMEOUT_MS = 5_000
// Telegram drops unread updates after a day, so an older topic may hold a rename Orca never saw.
const FOLLOW_MS = 24 * 60 * 60 * 1000
// Longer than one long poll; an older answer (the computer slept) says nothing about waiting updates.
const CAUGHT_UP_MS = 60_000

type AutomaticTopic = {
  createdAt: number
  /** Aborted once the topic is no longer Orca's to name, so a waiting rename can't land. */
  ended: AbortController
  name?: string
  /** The title whose rename last failed. */
  failed?: string
  renaming?: true
}

export class TelegramTopicTitles {
  // In memory only: a user's rename while Orca was closed could be missed, so a restart follows none.
  private readonly topics = new Map<string, AutomaticTopic>()

  /** When each bot last had no Telegram update waiting: a waiting one may be the user's rename. */
  private readonly caughtUpAt = new Map<string, number>()

  constructor(
    private readonly deps: {
      seam: () => ExternalConversationSeam | null
      host: () => ExternalConversationHost
      getClient: (telegramBotId: string) => TelegramBotApiClient | null
      now: () => number
    }
  ) {}

  /** A private chat's topic was created or edited; only a name Telegram chose is Orca's to change. */
  noteTopic(telegramBotId: string, msg: TelegramMessage, mayAsk: boolean): void {
    if (!msg.forum_topic_created && !msg.forum_topic_edited?.name) {
      return
    }
    // An update still being read after a disconnect must not bring its topic back.
    if (!this.deps.getClient(telegramBotId)) {
      return
    }
    const externalId = telegramConversationExternalId({
      telegramBotId,
      chatId: msg.chat.id,
      kind: 'topic',
      threadId: msg.message_thread_id
    })
    this.end(externalId)
    for (const [id, topic] of this.topics) {
      if (this.expired(topic)) {
        this.end(id)
      }
    }
    if (mayAsk && msg.forum_topic_created?.is_name_implicit) {
      this.topics.set(externalId, { createdAt: this.deps.now(), ended: new AbortController() })
    }
  }

  noteCaughtUp(telegramBotId: string, caughtUp: boolean): void {
    if (!caughtUp) {
      this.caughtUpAt.delete(telegramBotId)
      return
    }
    this.caughtUpAt.set(telegramBotId, this.deps.now())
    for (const id of this.topics.keys()) {
      if (id.startsWith(`telegram:${telegramBotId}:`)) {
        this.follow(id)
      }
    }
  }

  watch(): () => void {
    const { chat } = this.deps.host()
    return chat
      ? watchChatNames(chat, () => [...this.topics.keys()].forEach((id) => this.follow(id)))
      : () => {}
  }

  /** A message arrived in the topic, so a title that failed is worth asking for again. */
  sync(externalId: string): void {
    const topic = this.topics.get(externalId)
    if (topic) {
      topic.failed = undefined
    }
    this.follow(externalId)
  }

  /** Renames in the background. Any chat's name change lands here, so a failed title is not retried. */
  private follow(externalId: string): void {
    const topic = this.topics.get(externalId)
    if (topic && this.expired(topic)) {
      this.end(externalId)
    } else if (topic && !topic.renaming) {
      void this.rename(externalId, topic).catch((error: unknown) =>
        console.warn('[telegram-topic-titles]', error)
      )
    }
  }

  clearBot(telegramBotId?: string): void {
    void (telegramBotId ? this.caughtUpAt.delete(telegramBotId) : this.caughtUpAt.clear())
    for (const id of this.topics.keys()) {
      if (!telegramBotId || id.startsWith(`telegram:${telegramBotId}:`)) {
        this.end(id)
      }
    }
  }

  private end(externalId: string): void {
    this.topics.get(externalId)?.ended.abort()
    this.topics.delete(externalId)
  }

  private caughtUp = (telegramBotId: string): boolean =>
    this.deps.now() - (this.caughtUpAt.get(telegramBotId) ?? -Infinity) < CAUGHT_UP_MS

  private expired = (topic: AutomaticTopic): boolean =>
    this.deps.now() - topic.createdAt >= FOLLOW_MS

  /** One request at a time per topic, so an older title never lands last. */
  private async rename(externalId: string, topic: AutomaticTopic): Promise<void> {
    const target = parseTelegramConversationExternalId(externalId)
    topic.renaming = true
    try {
      while (!topic.ended.signal.aborted && !this.expired(topic)) {
        const name = this.title(externalId)
        const client = target && this.deps.getClient(target.telegramBotId)
        if (!client || !this.caughtUp(target.telegramBotId)) {
          return
        }
        if (!target.threadId || !name || name === topic.name || name === topic.failed) {
          return
        }
        try {
          await client.editForumTopic({
            chatId: target.chatId,
            messageThreadId: target.threadId,
            name,
            signal: topic.ended.signal,
            timeoutMs: RENAME_TIMEOUT_MS
          })
          topic.name = name
        } catch (error) {
          if (topic.ended.signal.aborted) {
            return
          }
          if (error instanceof TelegramApiError && /not[ _]modified/i.test(error.description)) {
            topic.name = name
            continue
          }
          topic.failed = name
          console.warn('[telegram-topic-titles]', error)
        }
      }
    } finally {
      // Cleared as the loop ends, not a tick later, so a title published right after is not missed.
      topic.renaming = undefined
    }
  }

  private title(externalId: string): string | null {
    const sessionId = this.deps.seam()?.linkedChat({ source: 'telegram', externalId })?.sessionId
    const chat = sessionId
      ? this.deps.host().chat?.current()?.deps.store.getConversation(sessionId)
      : null
    // A name typed in Orca stays there: the topic may be a teammate's.
    if (!chat?.conversationName || chat.conversationNameSource === 'user') {
      return null
    }
    // After a /clear or rewind, the title can come from a message typed in Orca, not in the topic.
    if (chat.providerContextBoundary) {
      return null
    }
    // Masked before the cut, which could leave part of a key unrecognized.
    const name = redactPostText(chat.conversationName).trim()
    return name.length > MAX_TOPIC_NAME_LENGTH
      ? `${sliceAtCodeUnitLimit(name, MAX_TOPIC_NAME_LENGTH - 1)}…`
      : name
  }
}
