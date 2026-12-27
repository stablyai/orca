// This chat's questions its host says still wait on the owner, newest first. The bots' shared Needs you
// lists name the items; each one's own read names which of its asks waits, as its row shows it.
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { useBotNeedsYouLists } from '@/components/bots/items/list/use-bot-needs-you-items'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import type { BotRef } from '@/lib/bot-hosts'
import { useBotForChat, useBotGroupForWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { useReusedArrayIdentity } from '@/lib/list-interaction/use-reused-array-identity'
import { useNow } from '@/lib/window-activity/use-now'
import { useShallow } from '@/store/shallow'
import { botItemQuestionLine } from '#shared/bots/items/bot-item-ask'
import { botItemHostWaitingAsk } from '#shared/bots/items/bot-item-question-answers'
import { isBotItemSnoozed, parseBotItemEventId, type BotItem } from '#shared/bots/items/bot-items'
import type { NativeChatTranscriptSlot } from '../conversation/slots/native-chat-transcript-slots'
import { getLiveItem, liveItemKey, subscribeLiveItem } from './bot-item-live-cache'

/** Its row in the loaded transcript. */
export type NativeChatAskPlace = { id: string; slotIndex: number; askIndex: number }

export type NativeChatWaitingAsk = {
  uid: string
  question: string
  askedAt: number
  /** Null when it was asked before (or after) the history now loaded. */
  place: NativeChatAskPlace | null
  home: BotRef
  ownerBotId: string
}

type Waiting = { bot: BotRef; item: BotItem }

// Past this many the list's own question stands in for each item's read.
const MAX_ITEM_READS = 20
const NO_ASKS: readonly NativeChatWaitingAsk[] = []

const eventOf = (item: BotItem): number => parseBotItemEventId(item.lastEventId) ?? 0

/** Follows each listed item's own read; until one lands, the listed item answers for it. */
function useItemReads(listed: readonly Waiting[]): readonly BotItem[] {
  const subscribe = useCallback(
    (listener: () => void) => {
      const stops = listed
        .slice(0, MAX_ITEM_READS)
        .map(({ bot, item }) => subscribeLiveItem(bot, item.uid, listener))
      return () => stops.forEach((stop) => stop())
    },
    [listed]
  )
  const snapshot = useShallow((waiting: readonly Waiting[]) =>
    waiting.map(({ bot, item }) => {
      const live = getLiveItem(liveItemKey(bot, item.uid))
      return live && eventOf(live) >= eventOf(item) ? live : item
    })
  )
  return useSyncExternalStore(subscribe, () => snapshot(listed))
}

function askedAtOf(item: BotItem): number {
  return item.question?.asked?.at ?? item.lastActivityAt
}

function transcriptAsks(slots: readonly NativeChatTranscriptSlot[], botId: string | undefined) {
  const asks = []
  for (let slotIndex = slots.length - 1; slotIndex >= 0; slotIndex -= 1) {
    const slot = slots[slotIndex]!
    if (slot.kind !== 'message' || !slot.needsYou) {
      continue
    }
    const { id, timestamp, botItemNote } = slot.message
    const ownerBotId = botItemNote?.owner?.botId ?? botId
    for (let askIndex = slot.needsYou.length - 1; ownerBotId && askIndex >= 0; askIndex -= 1) {
      const ask = slot.needsYou[askIndex]!
      asks.push({ ...ask, ownerBotId, timestamp, place: { id, slotIndex, askIndex } })
    }
  }
  return asks
}

/** `unloaded`: history this chat has but does not show now. An ask in it has no row to go to. */
export function useNativeChatWaitingAsks(
  slots: readonly NativeChatTranscriptSlot[],
  unloaded: { older: boolean; newer: boolean }
): readonly NativeChatWaitingAsk[] {
  const { older, newer } = unloaded
  const owner = useNativeChatVisualOwner()
  const sessionId = owner?.sessionId
  const bot = useBotForChat(owner)
  const group = useBotGroupForWorkspace(bot ? null : (owner?.worktreeId ?? null))
  const home = bot ?? group
  const hostId = home?.hostId
  const homeBotId = bot?.id
  const asks = useMemo(() => transcriptAsks(slots, homeBotId), [slots, homeBotId])
  const loaded = useMemo(() => {
    const times = slots.flatMap((slot) =>
      slot.kind === 'message' && slot.message.timestamp !== null ? [slot.message.timestamp] : []
    )
    return times.length ? { from: times[0]!, to: times.at(-1)! } : null
  }, [slots])
  const botIds = useReusedArrayIdentity(
    [
      ...new Set([...(homeBotId && older ? [homeBotId] : []), ...asks.map((ask) => ask.ownerBotId)])
    ].sort()
  )
  const bots = useMemo(() => (hostId ? botIds.map((id) => ({ hostId, id })) : []), [botIds, hostId])
  const lists = useBotNeedsYouLists(bots)
  const now = useNow(60_000, bots.length > 0)
  const askedUids = useReusedArrayIdentity([...new Set(asks.map((ask) => ask.uid))])
  const listed = useReusedArrayIdentity(
    useMemo(() => {
      const here = new Set(askedUids)
      return bots.flatMap((ref, index) =>
        (lists[index]?.items ?? [])
          .filter((item) => here.has(item.uid) || item.chat.id === sessionId)
          .map((item) => ({ bot: ref, item }))
      )
    }, [askedUids, bots, lists, sessionId])
  )
  const items = useItemReads(listed)
  return useMemo(() => {
    if (!home || !loaded) {
      return NO_ASKS
    }
    const waiting = new Map<string, { item: BotItem; ownerBotId: string; askId: string | null }>()
    for (const [index, item] of items.entries()) {
      const askId = botItemHostWaitingAsk(item)
      // The list follows a snooze at once; an item's own read may be from before it.
      const { item: fromList, bot: itemBot } = listed[index]!
      if (item.status === 'needs_you' && !isBotItemSnoozed(fromList, now)) {
        waiting.set(item.uid, { item, ownerBotId: itemBot.id, askId })
      }
    }
    const found: NativeChatWaitingAsk[] = []
    const add = (
      uid: string,
      ownerBotId: string,
      question: string,
      askedAt: number,
      place: NativeChatAskPlace | null
    ): void => {
      found.push({
        uid,
        ownerBotId,
        question: botItemQuestionLine(question) || question,
        askedAt,
        place,
        home
      })
    }
    for (const { uid, questionId, question, ownerBotId, timestamp, place } of asks) {
      const entry = waiting.get(uid)
      if (entry && (!questionId || questionId === entry.askId)) {
        // A question noted twice counts once, at its newest row.
        waiting.delete(uid)
        add(uid, ownerBotId, question, timestamp ?? askedAtOf(entry.item), place)
      }
    }
    for (const { item, ownerBotId } of waiting.values()) {
      const askedAt = askedAtOf(item)
      // One asked within the loaded span has a row on its way, so it is not offered as missing.
      if (
        item.chat.id === sessionId &&
        ((older && askedAt < loaded.from) || (newer && askedAt > loaded.to))
      ) {
        add(item.uid, ownerBotId, item.question?.text || item.title, askedAt, null)
      }
    }
    return found.length ? found.sort((a, b) => b.askedAt - a.askedAt) : NO_ASKS
  }, [asks, home, items, listed, loaded, newer, now, older, sessionId])
}
