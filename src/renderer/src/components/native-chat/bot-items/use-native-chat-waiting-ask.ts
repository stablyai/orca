// The newest ask in the transcript its host confirms still waits on the owner. Reads one item at a
// time, newest first, skipping the home bot's items when its count is zero.
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import type { BotRef } from '@/lib/bot-hosts'
import { useListedBotItemsNeedingOwner } from '@/lib/bot-catalog'
import { useBotForChat, useBotGroupForWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { useNow } from '@/lib/window-activity/use-now'
import { botItemHostWaitingAsk } from '#shared/bots/items/bot-item-question-answers'
import { isBotItemSnoozed, type BotItem } from '#shared/bots/items/bot-items'
import type { NativeChatBotAskedItem } from '#shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import type { NativeChatTranscriptSlot } from '../conversation/slots/native-chat-transcript-slots'
import { getLiveItem, liveItemKey, subscribeLiveReadCache } from './bot-item-live-cache'
import { isBotAskedItemWaiting, useBotItemLiveRead } from './bot-item-live-read'

export type NativeChatWaitingAsk = {
  id: string
  slotIndex: number
  /** Which of its message's Needs you rows. */
  rowIndex: number
  item: NativeChatBotAskedItem
  bot: BotRef
}

// Bounds the reads when what waits was asked somewhere else.
const MAX_ASKS = 20
const NO_ASKS: readonly NativeChatWaitingAsk[] = []
const subscribeToNothing = (): (() => void) => () => {}

function newestAsks(
  slots: readonly NativeChatTranscriptSlot[],
  bot: BotRef | null,
  hostId: BotRef['hostId'],
  homeHasAsks: boolean
): readonly NativeChatWaitingAsk[] {
  const asks: NativeChatWaitingAsk[] = []
  for (let slotIndex = slots.length - 1; slotIndex >= 0; slotIndex -= 1) {
    const slot = slots[slotIndex]!
    if (slot.kind !== 'message' || !slot.needsYou) {
      continue
    }
    const ownerBotId = slot.message.botItemNote?.owner?.botId
    const itemBot = ownerBotId ? { hostId, id: ownerBotId } : bot
    if (!itemBot || (!homeHasAsks && itemBot.id === bot?.id)) {
      continue
    }
    for (let rowIndex = slot.needsYou.length - 1; rowIndex >= 0; rowIndex -= 1) {
      const item = slot.needsYou[rowIndex]!
      asks.push({ id: slot.message.id, slotIndex, rowIndex, item, bot: itemBot })
      if (asks.length === MAX_ASKS) {
        return asks
      }
    }
  }
  return asks.length ? asks : NO_ASKS
}

function waitsNow(item: NativeChatBotAskedItem, live: BotItem, now: number): boolean {
  return isBotAskedItemWaiting(item, live) && !isBotItemSnoozed(live, now)
}

export function useNativeChatWaitingAsk(
  slots: readonly NativeChatTranscriptSlot[]
): NativeChatWaitingAsk | null {
  const owner = useNativeChatVisualOwner()
  const bot = useBotForChat(owner)
  const group = useBotGroupForWorkspace(bot ? null : (owner?.worktreeId ?? null))
  const hostId = (bot ?? group)?.hostId ?? null
  const homeHasAsks = useListedBotItemsNeedingOwner(bot) !== 0
  const asks = useMemo(
    () => (hostId ? newestAsks(slots, bot, hostId, homeHasAsks) : NO_ASKS),
    [homeHasAsks, slots, bot, hostId]
  )
  const now = useNow(60_000, asks.length > 0)
  // The first ask not known to be settled: the one that waits, or the next one to read.
  const firstOpen = useCallback(
    () =>
      asks.find(({ bot: itemBot, item }) => {
        const live = getLiveItem(liveItemKey(itemBot, item.uid))
        return live === null || waitsNow(item, live, now)
      }),
    [asks, now]
  )
  const ask = useSyncExternalStore(
    asks.length ? subscribeLiveReadCache : subscribeToNothing,
    firstOpen
  )
  const live = useBotItemLiveRead(ask?.bot ?? null, ask?.item.uid ?? '')
  if (!ask || !live || !waitsNow(ask.item, live, now)) {
    return null
  }
  // A row stays open on a stale read. Offer a jump only once the host confirms this question.
  return !ask.item.questionId || botItemHostWaitingAsk(live) === ask.item.questionId ? ask : null
}
