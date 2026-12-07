// Where a past ask in a bot chat stands, read from its item's newest events: re-read when the bot's
// items change, so an answer given in Items shows on the chat's card.
import { useEffect, useState } from 'react'
import { showBotItem } from '@/components/bots/items/use-bot-items'
import type { BotRef } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import {
  botItemAskState,
  type BotItemAskState
} from '../../../../../shared/bots/bot-item-question-answers'

/** Null while unread, and for an older note that names no ask. */
export function useBotItemAskState(
  bot: BotRef | null,
  uid: string,
  askId: string | undefined
): BotItemAskState | null {
  const [state, setState] = useState<{ key: string; value: BotItemAskState } | null>(null)
  const { hostId, id } = bot ?? { hostId: null, id: null }
  // Another bot's or host's result never shows while this one's read is pending or failed.
  const key = JSON.stringify([hostId, id, uid, askId])
  useEffect(() => {
    if (!id || !askId) {
      return
    }
    let live = true
    // One read at a time, as an item view reads: a change during it reads once more after, so an
    // older read never lands over a newer one.
    let running = false
    let again = false
    const read = async (): Promise<void> => {
      if (running) {
        again = true
        return
      }
      running = true
      try {
        const page = await showBotItem({ hostId, id }, uid, { newest: true })
        if (live) {
          setState({ key, value: botItemAskState(page.item, page.events, askId) })
        }
      } catch (error) {
        console.warn('[bots] items: reading an ask’s item failed', error)
      }
      running = false
      if (again && live) {
        again = false
        void read()
      }
    }
    void read()
    const stop = onBotsChanged(
      (_host, scope) => {
        // A notice naming this bot's changed items re-reads only for this one; others re-read.
        const named = scope?.itemUids?.[id]
        if (!named || named.includes(uid)) {
          void read()
        }
      },
      hostId,
      { botId: id, kinds: ['items'] }
    )
    return () => {
      live = false
      stop()
    }
  }, [hostId, id, uid, askId, key])
  return state?.key === key ? state.value : null
}
