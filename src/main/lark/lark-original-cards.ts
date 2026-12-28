// Reads Feishu/Lark cards as their sender wrote them: a normal read leaves out most of a card's words.
import { extractLarkCardText, isOriginalLarkCard2 } from './lark-card-text'
import { larkNamesAt } from './lark-mentions'
import type { LarkListedMessage, LarkRestClient } from './lark-rest-client'

const ORIGINAL_CARDS_WAIT_MS = 3_000

export type OriginalCardsRequest = {
  cardMsgContentType: 'user_card_content'
  maxRateLimitRetries: number
  timeoutMs: number
}

const isCard = (msg: LarkListedMessage): boolean => msg.msgType === 'interactive' && !msg.deleted

/** Card 2.0 only: Lark's own form of a Card 1.0 reads well, while its original can lack a line. */
const hasOwnWords = ({ bodyContent }: LarkListedMessage): boolean =>
  isOriginalLarkCard2(bodyContent) && extractLarkCardText(bodyContent) !== '[card]'

/** `messages` with each card's own words; a card keeps Lark's form when the original is late, refused or wordless. */
export async function withOriginalLarkCards(
  messages: LarkListedMessage[],
  read: (request: OriginalCardsRequest) => Promise<LarkListedMessage[]>,
  timeoutMs = ORIGINAL_CARDS_WAIT_MS
): Promise<LarkListedMessage[]> {
  if (timeoutMs <= 0 || !messages.some(isCard)) {
    return messages
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  // timeoutMs ends one request; a token refresh or a retry could still run past it.
  const late = new Promise<LarkListedMessage[]>((resolve) => {
    timer = setTimeout(resolve, timeoutMs, [])
  })
  const request = {
    cardMsgContentType: 'user_card_content',
    maxRateLimitRetries: 0,
    timeoutMs
  } as const
  const originals = await Promise.race([read(request).catch(() => []), late])
  clearTimeout(timer)
  const byId = new Map(originals.filter(hasOwnWords).map((msg) => [msg.messageId, msg]))
  return messages.map((msg) => (isCard(msg) && byId.get(msg.messageId)) || msg)
}

/** Adds the names Lark leaves out of a card's mentions, as it does for every bot. */
export async function addLarkCardNames(
  names: Map<string, string>,
  messages: readonly LarkListedMessage[],
  client: LarkRestClient,
  chatId: string,
  waitMs?: number
): Promise<void> {
  const unnamed = messages
    .filter(isCard)
    .flatMap((msg) => msg.mentions ?? [])
    .some(({ openId, name }) => openId && !name && !names.get(openId))
  if (unnamed) {
    for (const [openId, name] of await larkNamesAt(client, { chatId }, waitMs)) {
      if (name && !names.get(openId)) {
        names.set(openId, name)
      }
    }
  }
}
