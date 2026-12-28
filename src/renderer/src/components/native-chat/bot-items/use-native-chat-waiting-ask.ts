import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { useShallow } from '@/store/shallow'
import { getLiveItem, liveItemKey, subscribeLiveItem } from './bot-item-live-cache'
import { openBotItem } from '@/components/bots/items/opening/bot-item-open'
import { useBotNeedsYouLists } from '@/components/bots/hosts/use-bot-needs-you-items'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { useBotForChat, useBotGroupForWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { useReusedArrayIdentity } from '@/lib/list-interaction/use-reused-array-identity'
import { useNow } from '@/lib/window-activity/use-now'
import { botItemHostWaitingAsk } from '#shared/bots/items/bot-item-question-answers'
import { isBotItemSnoozed } from '#shared/bots/items/bot-items'
import type { NativeChatBotAskedItem } from '#shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import type { NativeChatTranscriptSlot } from '../conversation/slots/native-chat-transcript-slots'

export type NativeChatWaitingAsk = {
  id: string
  slotIndex: number
  rowIndex: number
  item: NativeChatBotAskedItem
  count: number
  open: () => void
}

/** Match the host's open questions to their newest occurrence in this transcript. */
export function useNativeChatWaitingAsk(
  slots: readonly NativeChatTranscriptSlot[]
): NativeChatWaitingAsk | null {
  const owner = useNativeChatVisualOwner()
  const bot = useBotForChat(owner)
  const group = useBotGroupForWorkspace(bot ? null : (owner?.worktreeId ?? null))
  const home = bot ?? group
  const hostId = home?.hostId
  const questions = useMemo(() => {
    if (!hostId) {
      return []
    }
    const rows = []
    for (let slotIndex = slots.length - 1; slotIndex >= 0; slotIndex--) {
      const slot = slots[slotIndex]!
      if (slot.kind !== 'message' || !slot.needsYou) {
        continue
      }
      const ownerBotId = slot.message.botItemNote?.owner?.botId
      const botId = ownerBotId ?? bot?.id
      if (botId) {
        rows.push({ botId, ownerBotId, id: slot.message.id, slotIndex, items: slot.needsYou })
      }
    }
    return rows
  }, [slots, bot?.id, hostId])
  const ids = useReusedArrayIdentity([...new Set(questions.map((row) => row.botId))].sort())
  const owners = useMemo(() => (hostId ? ids.map((id) => ({ hostId, id })) : []), [ids, hostId])
  const lists = useBotNeedsYouLists(owners)
  const now = useNow(60_000, owners.length > 0)
  // A partially answered ask can still wait after its list question has been cleared.
  const notedKeys = useReusedArrayIdentity(
    useMemo(() => {
      if (!hostId) {
        return []
      }
      return questions.flatMap(({ botId, items }) =>
        items
          .filter((item) => item.questionId)
          .map((item) => liveItemKey({ id: botId, hostId }, item.uid))
      )
    }, [questions, hostId])
  )
  const ambiguous = useMemo(() => {
    const noted = new Set(notedKeys)
    return owners.flatMap((owner, index) =>
      (lists[index]?.items ?? []).flatMap((item) => {
        if (botItemHostWaitingAsk(item) || isBotItemSnoozed(item, now)) {
          return []
        }
        const key = liveItemKey(owner, item.uid)
        return noted.has(key) ? [{ owner, key, uid: item.uid, lastEventId: item.lastEventId }] : []
      })
    )
  }, [notedKeys, owners, lists, now])
  const subscribe = useCallback(
    (notify: () => void) => {
      const stops = ambiguous.map(({ owner, uid }) => subscribeLiveItem(owner, uid, notify))
      return () => stops.forEach((stop) => stop())
    },
    [ambiguous]
  )
  const snapshot = useShallow((entries: typeof ambiguous) =>
    entries.map(({ key }) => getLiveItem(key))
  )
  const live = useSyncExternalStore(subscribe, () => snapshot(ambiguous))
  return useMemo(() => {
    if (!home) {
      return null
    }
    const byBot = new Map<string, Map<string, string | null>>()
    for (const [index, owner] of owners.entries()) {
      const pending = new Map<string, string | null>()
      for (const item of lists[index]?.items ?? []) {
        if (!isBotItemSnoozed(item, now)) {
          pending.set(item.uid, botItemHostWaitingAsk(item))
        }
      }
      byBot.set(owner.id, pending)
    }
    for (const [index, entry] of ambiguous.entries()) {
      const { owner, uid } = entry
      const item = live[index]
      if (
        item?.status === 'needs_you' &&
        item.lastEventId === entry.lastEventId &&
        !isBotItemSnoozed(item, now)
      ) {
        byBot.get(owner.id)?.set(uid, botItemHostWaitingAsk(item))
      }
    }
    let newest: Omit<NativeChatWaitingAsk, 'count'> | undefined
    let count = 0
    for (const { botId, ownerBotId, id, slotIndex, items } of questions) {
      const pending = byBot.get(botId)
      if (!pending?.size) {
        continue
      }
      for (let rowIndex = items.length - 1; rowIndex >= 0; rowIndex--) {
        const item = items[rowIndex]!
        if (item.questionId && pending.get(item.uid) !== item.questionId) {
          continue
        }
        // Repeated notes for the same pending item count once.
        if (pending.delete(item.uid)) {
          count++
          if (!newest) {
            newest = {
              id,
              slotIndex,
              rowIndex,
              item,
              open: () => openBotItem(home, item.uid, ownerBotId)
            }
          }
        }
      }
    }
    return newest ? { ...newest, count } : null
  }, [home, owners, lists, now, questions, ambiguous, live])
}
