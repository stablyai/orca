// Which asks a chat row can answer in place: one decision, one pick, and only while the host's own
// read says that very ask waits. Every other ask is answered on its item.
import { useCallback } from 'react'
import type { BotRef } from '@/lib/bot-hosts'
import { useBotForChat, useBotGroupForWorkspace } from '@/components/bots/bot-workspace'
import { botHostTakes } from '@/components/bots/bot-host-capability'
import { BOTS_ITEM_COMMENT_QUESTION_ID_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import {
  botItemQuestionLine,
  type BotItemQuestionShape,
  type BotItemQuickReply
} from '../../../../../shared/bots/bot-item-ask'
import { botItemAskContext } from '../../../../../shared/bots/bot-item-ask-context'
import { botItemHostWaitingAsk } from '../../../../../shared/bots/bot-item-question-answers'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import type { NativeChatBotAskedItem } from '../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import type { NativeChatVisualOwner } from '../media/visuals/native-chat-visual-owner'
import { getLiveItem, getTakenAnswer, liveItemKey } from './bot-item-live-cache'

export type BotItemInlineAsk = {
  askId: string
  shape: BotItemQuestionShape
  /** Every line of the question, as plain words. */
  question: string
  context: string
  replies: readonly BotItemQuickReply[]
}

export function botItemInlineAsk(
  item: NativeChatBotAskedItem,
  live: Pick<BotItem, 'status' | 'question' | 'waitingAsk'> | null
): BotItemInlineAsk | null {
  const asked = live?.question
  if (
    !asked ||
    !item.questionId ||
    asked.eventId !== item.questionId ||
    botItemHostWaitingAsk(live) !== item.questionId ||
    asked.images?.length ||
    asked.decisions?.length !== 1
  ) {
    return null
  }
  const decision = asked.decisions[0]!
  const context = botItemAskContext(asked.text, asked.decisions)
  // Context that can't be told apart is never left out silently.
  if (decision.multi || decision.replies.length === 0 || context === null) {
    return null
  }
  return {
    askId: asked.eventId,
    shape: { body: context, decisions: asked.decisions },
    question: decision.question.split('\n').map(botItemQuestionLine).filter(Boolean).join('\n'),
    context,
    replies: decision.replies
  }
}

/** Whether the bot's host refuses an answer to an ask that no longer waits. */
export function botHostPairsAnswers(bot: BotRef): boolean {
  return botHostTakes(bot, BOTS_ITEM_COMMENT_QUESTION_ID_RUNTIME_CAPABILITY)
}

/** Where a chat's asked items live: the bot's page they open on, and the bot that owns each. */
export function useBotAskOwners(owner: NativeChatVisualOwner | null) {
  const bot = useBotForChat(owner)
  const group = useBotGroupForWorkspace(bot ? null : (owner?.worktreeId ?? null))
  const home: BotRef | null = bot ?? group
  // The note's owner, else this bot's own chat's (a group owns none).
  const itemBotOf = useCallback(
    (ownerBotId?: string): BotRef | null =>
      home && ownerBotId && ownerBotId !== bot?.id ? { hostId: home.hostId, id: ownerBotId } : bot,
    [home, bot]
  )
  return { home, itemBotOf }
}

/** Reads an ask's inline answer by its item's last live read, for height estimates. It never
 *  subscribes: a row that mounts is measured. */
export function useBotItemInlineAskReader(owner: NativeChatVisualOwner | null) {
  const { itemBotOf } = useBotAskOwners(owner)
  return useCallback(
    (item: NativeChatBotAskedItem, ownerBotId?: string): BotItemInlineAsk | null => {
      const bot = itemBotOf(ownerBotId)
      if (!bot || !botHostPairsAnswers(bot)) {
        return null
      }
      const key = liveItemKey(bot, item.uid)
      const ask = botItemInlineAsk(item, getLiveItem(key))
      return ask && getTakenAnswer(key, ask.askId) === null ? ask : null
    },
    [itemBotOf]
  )
}
