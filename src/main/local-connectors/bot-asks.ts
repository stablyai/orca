// How often other bots may ask one of ours, so two that keep naming each other stop. The
// limits are the same as on Slack.
import type { InboundMessage } from './admission'

export const MAX_BOT_ASKS_IN_A_ROW = 6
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

const conversationKey = ({ accountId, place, conversationId }: InboundMessage): string =>
  `${accountId}:${conversationId ?? place.threadId ?? place.chatId}`

/** Said once, to everyone there. The name is plain text: a tag in it would wake that bot. */
export const botLimitText = (name: string): string =>
  `${name.replace(/[@<>/]/g, '').trim() || 'Another bot'} has asked me ${MAX_BOT_ASKS_IN_A_ROW} times in a row, so I stopped here. Reply to me and we go on.`

export class LocalBotAsks {
  // Each conversation's requests from bots since a person last asked there.
  private readonly inARow = new Map<string, number>()
  // When each bot last started new conversations in each chat, oldest first.
  private readonly starts = new Map<string, number[]>()

  /** Whether a bot's request goes ahead; one that does is counted. `stopped` is the first one refused
   *  since a person last asked. */
  take(msg: InboundMessage, now: number): 'taken' | 'refused' | 'stopped' {
    const outcome = this.count(msg, now)
    if (outcome !== 'taken') {
      const { accountId, place, author } = msg
      // Ids only, so a loop between two bots shows in the logs.
      console.warn('[connector] another bot asked too often; a person must ask next', {
        accountId,
        chatId: place.chatId,
        authorId: author.id
      })
    }
    return outcome
  }

  /** Takes back that the stop was said, when the line could not be sent and nobody wrote meanwhile. */
  unsaid(msg: InboundMessage): void {
    const key = conversationKey(msg)
    if ((this.inARow.get(key) ?? 0) > MAX_BOT_ASKS_IN_A_ROW) {
      setNewest(this.inARow, key, MAX_BOT_ASKS_IN_A_ROW)
    }
  }

  private count(msg: InboundMessage, now: number): 'taken' | 'refused' | 'stopped' {
    const { accountId, place, author } = msg
    const conversation = conversationKey(msg)
    const count = this.inARow.get(conversation) ?? 0
    if (count >= MAX_BOT_ASKS_IN_A_ROW) {
      setNewest(this.inARow, conversation, MAX_BOT_ASKS_IN_A_ROW + 1)
      return count === MAX_BOT_ASKS_IN_A_ROW ? 'stopped' : 'refused'
    }
    if (!place.threadId) {
      const key = `${accountId}:${place.chatId}:${author.id}`
      const recent = (this.starts.get(key) ?? []).filter((at) => now - at < BOT_START_WINDOW_MS)
      if (recent.length >= MAX_BOT_STARTS) {
        return 'refused'
      }
      setNewest(this.starts, key, [...recent, now])
    }
    setNewest(this.inARow, conversation, count + 1)
    return 'taken'
  }

  personAsked(msg: InboundMessage): void {
    this.inARow.delete(conversationKey(msg))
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
