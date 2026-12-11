// Where a past ask in a bot chat stands, read from its item's newest events: re-read when the bot's
// items change, so an answer given in Items shows on the chat's card.
import { useEffect, useState } from 'react'
import { showBotItem, type BotItemShow } from '@/components/bots/items/use-bot-items'
import { callBotRpc, type BotRef } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { botChangeConcerns } from '../../../../../shared/bots/bot-change-scope'
import {
  botItemAskState,
  type BotItemAskState
} from '../../../../../shared/bots/bot-item-question-answers'

type AskRead = { key: string; value: BotItemAskState; ownerId: string }

/** Null while unread or on failure, and for an older note that names no ask. */
export function useBotItemAskState(
  bot: BotRef | null,
  uid: string,
  askId: string | undefined,
  groupMembers?: readonly BotRef[]
): BotItemAskState | null {
  const [state, setState] = useState<AskRead | null>(null)
  const { hostId, id } = bot ?? { hostId: null, id: null }
  // Another bot's or host's result never shows while this one's read is pending or failed.
  const key = JSON.stringify([hostId, id, uid, askId, groupMembers !== undefined])
  useEffect(() => {
    if (!id || !askId) {
      return
    }
    let live = true
    // Coalesce changes during a read and skip its result when a fresh read is queued.
    let running = false
    let again = false
    const read = async (): Promise<void> => {
      if (running) {
        again = true
        return
      }
      running = true
      setState(null)
      try {
        const page = groupMembers
          ? await callBotRpc<BotItemShow>({ hostId }, 'bots.items.owner.show', {
              item: uid,
              newest: true
            })
          : await showBotItem({ hostId, id }, uid, { newest: true })
        if (live && !again && page?.item.uid === uid) {
          const ownerId = page.item.owner.botId
          const eligible = groupMembers
            ? groupMembers.some((member) => member.hostId === hostId && member.id === ownerId)
            : ownerId === id
          if (eligible) {
            setState({ key, value: botItemAskState(page.item, page.events, askId), ownerId })
          }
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
        // A reassignment may name a different member of the group on this host.
        const matches = (botId: string): boolean => {
          const named = scope?.itemUids?.[botId]
          return (
            (!named || named.includes(uid)) && botChangeConcerns(scope, { botId, kinds: ['items'] })
          )
        }
        if (
          groupMembers
            ? groupMembers.some((member) => member.hostId === hostId && matches(member.id))
            : matches(id)
        ) {
          void read()
        }
      },
      hostId,
      { botId: groupMembers ? undefined : id, kinds: ['items'] }
    )
    return () => {
      live = false
      stop()
    }
  }, [hostId, id, uid, askId, key, groupMembers])
  if (
    state?.key !== key ||
    (groupMembers &&
      !groupMembers.some((member) => member.hostId === hostId && member.id === state.ownerId))
  ) {
    return null
  }
  return state.value
}
