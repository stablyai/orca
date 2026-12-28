import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { useShallow } from '@/store/shallow'
import {
  getLiveItem,
  liveItemKey,
  subscribeLiveItem,
  type LiveBotItem
} from './bot-item-live-cache'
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
  slotIndex: number
  rowIndex: number
  item: NativeChatBotAskedItem
  open: () => void
}

/** Match the host's open questions to their newest occurrence in this transcript. */
export function useNativeChatWaitingAsks(
  slots: readonly NativeChatTranscriptSlot[]
): NativeChatWaitingAsk[] {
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
        rows.push({ botId, ownerBotId, slotIndex, items: slot.needsYou })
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
        items.map((item) => liveItemKey({ id: botId, hostId }, item.uid))
      )
    }, [questions, hostId])
  )
  const legacyKeys = useReusedArrayIdentity(
    useMemo(() => {
      if (!hostId) {
        return []
      }
      return questions.flatMap(({ botId, items }) =>
        items
          .filter((item) => !item.questionId)
          .map((item) => liveItemKey({ id: botId, hostId }, item.uid))
      )
    }, [questions, hostId])
  )
  const candidates = useMemo(() => {
    const noted = new Set(notedKeys)
    const legacyNotes = new Set(legacyKeys)
    return owners.flatMap((owner, index) =>
      (lists[index]?.items ?? []).flatMap((item) => {
        const key = liveItemKey(owner, item.uid)
        const legacy = legacyNotes.has(key)
        if (!legacy && botItemHostWaitingAsk(item)) {
          return []
        }
        return noted.has(key) ? [{ owner, key, item, legacy }] : []
      })
    )
  }, [notedKeys, legacyKeys, owners, lists])
  const ambiguous = useReusedArrayIdentity(
    candidates.filter(({ item }) => !isBotItemSnoozed(item, now))
  )
  const subscribe = useCallback(
    (notify: () => void) => {
      const stops = ambiguous.map(({ owner, item, legacy }) =>
        subscribeLiveItem(owner, item.uid, notify, legacy)
      )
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
      return []
    }
    const byBot = new Map<string, Map<string, LiveBotItem>>()
    for (const [index, owner] of owners.entries()) {
      const pending = new Map<string, LiveBotItem>()
      for (const item of lists[index]?.items ?? []) {
        if (!isBotItemSnoozed(item, now)) {
          pending.set(item.uid, item)
        }
      }
      byBot.set(owner.id, pending)
    }
    for (const [index, entry] of ambiguous.entries()) {
      const { owner } = entry
      const item = live[index]
      if (entry.legacy) {
        byBot.get(owner.id)?.delete(entry.item.uid)
      }
      if (
        item?.status === 'needs_you' &&
        item.lastEventId === entry.item.lastEventId &&
        !isBotItemSnoozed(item, now)
      ) {
        byBot.get(owner.id)?.set(entry.item.uid, item)
      }
    }
    const matches = new Map<string, NativeChatWaitingAsk>()
    for (const { botId, ownerBotId, slotIndex, items } of questions) {
      const pending = byBot.get(botId)
      if (!pending?.size) {
        continue
      }
      for (let rowIndex = items.length - 1; rowIndex >= 0; rowIndex--) {
        const item = items[rowIndex]!
        const current = pending.get(item.uid)
        if (!current) {
          continue
        }
        const waiting = botItemHostWaitingAsk(current)
        const key = liveItemKey({ hostId: home.hostId, id: botId }, item.uid)
        // Legacy notes lack an event ID. Match their text only until an exact note is found.
        if (item.questionId) {
          if (item.questionId !== waiting) {
            continue
          }
          pending.delete(item.uid)
        } else if (
          matches.has(key) ||
          !waiting ||
          (current.question?.eventId === waiting
            ? current.question.text
            : current.waitingQuestionText) !== item.question
        ) {
          continue
        }
        matches.set(key, {
          slotIndex,
          rowIndex,
          item,
          open: () => openBotItem(home, item.uid, ownerBotId)
        })
      }
    }
    return [...matches.values()].sort(
      (a, b) => b.slotIndex - a.slotIndex || b.rowIndex - a.rowIndex
    )
  }, [home, owners, lists, now, questions, ambiguous, live])
}
