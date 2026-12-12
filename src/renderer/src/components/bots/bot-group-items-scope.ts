import { useMemo } from 'react'
import { useBotOthersWorkScope } from '@/lib/bot-own-work'
import type { Bot } from '../../../../shared/bot-types'
import {
  botActivityRowChat,
  botNeedChat,
  botWorkerChatMap
} from '../../../../shared/bots/bot-group-items-scope'
import {
  botItemsByDispatch,
  botItemsNeedingOwner,
  filterBotItems
} from '../../../../shared/bots/bot-item-groups'
import type { BotItem } from '../../../../shared/bots/bot-items'
import { botActivityRowWaitsOnOwner, botNeedsYouCount } from '../../../../shared/bots/bot-now'
import { scopeBotActivityForStatus } from '../../../../shared/bots/bot-others-work'
import { botAutomationCardRows, botNextRun } from './bot-automation-card'
import type { BotItemsShownList } from './items/use-bot-items-shown-list'
import { useBotActivity } from './use-bot-activity'
import { useBotChatTree } from './use-bot-chat-tree'
import { useBotNeedsYouCount, useBotNow, type BotNeedView } from './use-bot-now'

export function useScopedMemberNow(
  bot: Bot,
  memberKey: string,
  chatIds: readonly string[] | null,
  readItems: readonly BotItem[] | undefined,
  list: Pick<BotItemsShownList, 'items' | 'staleDays'>,
  now: number
) {
  const botNow = useBotNow(bot)
  const botNeedsYou = useBotNeedsYouCount(bot, botNow)
  const activity = useBotActivity(bot)
  const others = useBotOthersWorkScope(bot)
  const { chats } = useBotChatTree(bot)
  const nextAt = botNextRun(botAutomationCardRows(bot, activity, now))?.nextAt ?? null
  return useMemo(() => {
    const byDispatch = botItemsByDispatch(readItems ?? [])
    const workers = botWorkerChatMap(chats)
    const lookup = {
      homeChatId: bot.chatSessionId ?? null,
      itemOf: (id: string) => byDispatch.get(id) ?? null,
      workerChatOf: (k: string) => workers.get(k)?.chatId ?? null
    }
    const inScope = (n: BotNeedView) => !chatIds || chatIds.includes(botNeedChat(n, lookup) ?? '\0')
    const needs = botNow.needs.filter(inScope).map((n) => ({ ...n, key: `${memberKey}:${n.key}` }))
    const stoppedForSignIn = chatIds
      ? []
      : botNow.stoppedForSignIn.map((r) => ({
          ...r,
          key: `${memberKey}:${r.key}`,
          hostId: bot.hostId
        }))
    if (!chatIds || chatIds.length === 0) {
      return {
        needs,
        stoppedForSignIn,
        needsYou: chatIds === null ? botNeedsYou : 0,
        working: chatIds === null ? botNow.working : 0,
        chats,
        nextAt
      }
    }
    const own = scopeBotActivityForStatus(activity, others, bot.hostId)
    const scopedItems = filterBotItems(list.items, { chatIds, botIds: null, needsYou: false })
    return {
      needs,
      stoppedForSignIn,
      needsYou: botNeedsYouCount(
        botNow.ownNeeds.filter(inScope).length,
        botItemsNeedingOwner(scopedItems, list.staleDays, now)
      ),
      working: [...own.workers, ...own.inProgress].filter(
        (r) =>
          !botActivityRowWaitsOnOwner(r.dot) &&
          chatIds.includes(botActivityRowChat(r, lookup) ?? '\0')
      ).length,
      chats,
      nextAt
    }
  }, [
    bot,
    memberKey,
    chatIds,
    readItems,
    list.items,
    list.staleDays,
    now,
    botNow,
    botNeedsYou,
    activity,
    others,
    chats,
    nextAt
  ])
}
