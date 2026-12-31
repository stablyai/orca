// A ready answer to an item's question, from its card in the list or on its page.
import {
  BOTS_ITEM_COMMENT_QUESTION_ID_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_REQUEST_ID_RUNTIME_CAPABILITY
} from '#shared/bot-runtime-capabilities'
import { botItemHostWaitingAsk } from '#shared/bots/items/bot-item-question-answers'
import { rereadBotItemViews } from '#shared/bots/items/bot-item-view-rereads'
import { isOpenBotItemStatus, type BotItem } from '#shared/bots/items/bot-items'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useOptionalRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { commentOnBotItem, readBotItem } from './bot-item-operations'
import { botItemOpenAsk } from './MobileBotItemAskCard'
import {
  needsYouQuestionKey,
  useHeldAnswer,
  type HeldAnswer,
  type NeedsYouSend
} from './needs-you-held-answers'
import { useHoldItemAnswer } from './use-hold-item-answer'
import { botItemWriteFailure } from './use-bot-item-moves'

type ReadyAnswer = { uid: string; askId: string; text: string; reply: number }

/** The send of one ready answer, `reply` its place among the question's. */
export function useBotItemAnswerSend(
  client: RpcClient | null,
  hostName: string
): (answer: ReadyAnswer) => NeedsYouSend {
  const t = useMobileTranslation()
  const questionIds = useOptionalRouteCapability(BOTS_ITEM_COMMENT_QUESTION_ID_RUNTIME_CAPABILITY)
  const requestIds = useOptionalRouteCapability(BOTS_ITEM_COMMENT_REQUEST_ID_RUNTIME_CAPABILITY)
  return ({ uid, askId, text, reply }) =>
    async (now) => {
      if (!client) {
        return t('bots.items.write.offline', '{{host}} is offline.', { host: hostName })
      }
      if (!now || !questionIds) {
        // Verify the item is still open on the same ask before posting, including on hosts released
        // before server-side closed/ended questionId refusals.
        const fresh = await readBotItem(client, uid, { newest: true })
        if (fresh.kind === 'failed') {
          return fresh.notFound
            ? t('bots.needs.changed', 'It changed before your answer went. Check it again.')
            : t('common.loadError.generic', 'Something went wrong. Try again.')
        }
        const { item, events } = fresh.value
        // The host's own word first: the ask can be older than the newest page of events.
        const waits = botItemHostWaitingAsk(item) ?? botItemOpenAsk(item, events)?.askId
        if (!isOpenBotItemStatus(item.status) || waits !== askId) {
          return t('bots.needs.changed', 'It changed before your answer went. Check it again.')
        }
      }
      const outcome = await commentOnBotItem(client, uid, text, {
        ...(questionIds ? { questionId: askId } : {}),
        // The same reply to the same ask is one comment, however often a lost answer is sent again.
        ...(requestIds ? { requestId: `needs-you:${askId}:${reply}` } : {})
      })
      return outcome.kind === 'done'
        ? null
        : outcome.kind === 'refused' && outcome.code === 'item_changed'
          ? outcome.message ||
            t('bots.items.ask.replaced', 'The agent asked a new question. Read it, then reply.')
          : botItemWriteFailure(outcome, hostName, t)
    }
}

/** The item page's own: an answer picked on its card, or on the item's row before it opened. */
export function useBotItemPageAnswer({
  client,
  hostName,
  itemKey,
  item,
  askId
}: {
  client: RpcClient | null
  hostName: string
  itemKey: string
  item: BotItem | null
  /** The ask that waits; null while none does. */
  askId: string | null
}): { held: HeldAnswer | null; choose: (label: string, text: string, reply: number) => void } {
  const key = item && askId ? needsYouQuestionKey(item.uid, askId) : ''
  const held = useHeldAnswer(key)
  const sendOf = useBotItemAnswerSend(client, hostName)
  const hold = useHoldItemAnswer()
  return {
    held,
    choose: (label, text, reply) => {
      if (!item || !askId) {
        return
      }
      const send = sendOf({ uid: item.uid, askId, text, reply })
      hold(key, label, async (now) => {
        const failure = await send(now)
        rereadBotItemViews(itemKey)
        return failure
      })
    }
  }
}
