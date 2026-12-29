// How often other bots may ask one of ours, so two that keep naming each other stop.
import {
  BotAsksInARowSchema,
  DEFAULT_BOT_ASKS_IN_A_ROW
} from '#shared/bots/core/bot-record-schemas'
import type { InboundMessage } from './admission'

export const MAX_BOT_STARTS = 20
export const BOT_START_WINDOW_MS = 5 * 60_000
const MAX_KEYS = 2_000

function setNewest<T>(map: Map<string, T>, key: string, value: T): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > MAX_KEYS) {
    map.delete(map.keys().next().value!)
  }
}

export class LocalBotAsks {
  // Each conversation's requests from bots since a person last asked there.
  private readonly inARow = new Map<string, number>()
  // When each bot last started new conversations in each chat, oldest first.
  private readonly starts = new Map<string, number[]>()

  /** Whether a bot's request goes ahead; one that does is counted. */
  take(msg: InboundMessage, now: number, limit?: number): boolean {
    const checked = limit === undefined ? undefined : BotAsksInARowSchema.safeParse(limit).data
    const allowed = this.count(msg, now, checked ?? DEFAULT_BOT_ASKS_IN_A_ROW)
    if (!allowed) {
      const { accountId, place, author } = msg
      // Ids only, so a loop between two bots shows in the logs.
      console.warn('[connector] another bot asked too often; a person must ask next', {
        accountId,
        chatId: place.chatId,
        authorId: author.id
      })
    }
    return allowed
  }

  private count(msg: InboundMessage, now: number, limit: number): boolean {
    const { accountId, place, author } = msg
    const conversation = `${accountId}:${msg.conversationId ?? place.threadId ?? place.chatId}`
    const count = this.inARow.get(conversation) ?? 0
    if (count >= limit) {
      return false
    }
    if (!place.threadId) {
      const key = `${accountId}:${place.chatId}:${author.id}`
      const recent = (this.starts.get(key) ?? []).filter((at) => now - at < BOT_START_WINDOW_MS)
      if (recent.length >= MAX_BOT_STARTS) {
        return false
      }
      setNewest(this.starts, key, [...recent, now])
    }
    setNewest(this.inARow, conversation, count + 1)
    return true
  }

  personAsked({ accountId, place, conversationId }: InboundMessage): void {
    this.inARow.delete(`${accountId}:${conversationId ?? place.threadId ?? place.chatId}`)
  }

  clear(prefix: string): void {
    for (const map of [this.inARow, this.starts]) {
      for (const key of map.keys()) {
        if (key.startsWith(prefix)) {
          map.delete(key)
        }
      }
    }
  }
}
