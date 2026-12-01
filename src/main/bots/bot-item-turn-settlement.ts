// Settles an item-scoped turn's deliveries: reads the turn's reply, strips NO_REPLY (falling back
// to the bot's own item comment when it answered on the item), and publishes owed Home notes.
import type { Bot } from '../../shared/bot-types'
import { addressedBotWords } from '../../shared/bot-quiet-result'
import {
  makeItemTurnReplyNote,
  type BotItemTurnReplyNote
} from '../../shared/bots/bot-item-turn-note'
import type { BotItemTurnRouterDeps } from './bot-item-turn-runtime'
import type { StoredItemTurnDelivery } from './bot-item-turn-store'

const NOTE_RETRY_DELAYS_MS = [1_500, 5_000, 15_000] as const

export type ItemTurnSessionState = {
  itemKey: string
  botId: string
  itemUid: string
  itemNumber: number
  itemTitle: string
  homeSessionId: string
  sessionId: string
  oweOwnerReply: boolean
  pendingAdmissions: number
  inFlight: Map<string, StoredItemTurnDelivery>
}

export async function settleItemTurnDeliveries<TBot extends Pick<Bot, 'id' | 'paused'>>(
  deps: BotItemTurnRouterDeps<TBot>,
  active: ItemTurnSessionState,
  turnId: string,
  outcome: 'finished' | 'failed',
  persist: (session: ItemTurnSessionState) => void
): Promise<void> {
  const operationIds = [...active.inFlight.values()].map((d) => d.operationId)
  const turn = await deps.readTurn(active.sessionId, turnId, operationIds).catch(() => null)
  const matched = takeMatchedDeliveries(active, turn?.messageIds ?? [])
  active.oweOwnerReply = [...active.inFlight.values()].some((d) => d.reason === 'item-comment')
  if (matched.length > 0) {
    persist(active)
  }
  const spoken = addressedBotWords(turn?.reply ?? '')
  for (const delivery of matched) {
    let replyText =
      outcome === 'failed'
        ? turn?.error?.trim() || spoken || 'Item work turn could not finish.'
        : (spoken ?? '')
    if (outcome === 'finished' && delivery.reason === 'item-comment' && !replyText) {
      const itemComment = await deps
        .readBotItemCommentSince?.(delivery.itemUid, delivery.admittedAt)
        .catch(() => null)
      if (itemComment) {
        replyText = itemComment
      }
    }
    const owesNote =
      (delivery.reason === 'item-comment' && (replyText.length > 0 || outcome === 'failed')) ||
      outcome === 'failed'
    if (!owesNote) {
      continue
    }
    const note = makeItemTurnReplyNote({
      deliveryKey: delivery.deliveryKey,
      itemUid: delivery.itemUid,
      itemNumber: delivery.itemNumber,
      itemTitle: delivery.itemTitle,
      sessionId: active.sessionId,
      outcome,
      reply: replyText,
      at: Date.now()
    })
    void publishNoteWithRetry(deps, active.botId, active.homeSessionId, note)
  }
}

function takeMatchedDeliveries(
  active: ItemTurnSessionState,
  messageIds: readonly string[]
): StoredItemTurnDelivery[] {
  if (messageIds.length > 0) {
    const idSet = new Set(messageIds)
    const matched: StoredItemTurnDelivery[] = []
    for (const [key, delivery] of active.inFlight) {
      if (delivery.messageIds.some((id) => idSet.has(id))) {
        matched.push(delivery)
        active.inFlight.delete(key)
      }
    }
    if (matched.length > 0) {
      return matched
    }
  }
  const first = active.inFlight.entries().next()
  if (!first.done) {
    active.inFlight.delete(first.value[0])
    return [first.value[1]]
  }
  return []
}

async function publishNoteWithRetry<TBot extends Pick<Bot, 'id' | 'paused'>>(
  deps: BotItemTurnRouterDeps<TBot>,
  botId: string,
  homeSessionId: string,
  note: BotItemTurnReplyNote
): Promise<void> {
  const delays = deps.noteRetryDelaysMs ?? NOTE_RETRY_DELAYS_MS
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      await deps.publishHomeNote(botId, homeSessionId, note)
      return
    } catch (error) {
      if (attempt === delays.length) {
        console.warn('[bots] could not publish item turn reply note to Home', error)
        return
      }
      await new Promise<void>((r) => setTimeout(r, delays[attempt]).unref?.())
    }
  }
}
