// Where a past ask in a bot chat stands, read from its item's newest events: re-read when the bot's
// items change, so an answer given in Items shows on the chat's card.
import { useEffect, useState } from 'react'
import { showBotItem } from '@/components/bots/items/use-bot-items'
import { showGroupBotItem } from '@/components/bots/items/bot-item-open'
import { isSameBot, type BotRef } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { botChangeConcerns } from '../../../../../shared/bots/bot-change-scope'
import {
  botItemAskState,
  type BotItemAskState
} from '../../../../../shared/bots/bot-item-question-answers'

type AskRead = { value: BotItemAskState; owner?: BotRef }

/** Null while unread or on failure, and for an older note that names no ask. */
export function useBotItemAskState(
  bot: BotRef | null,
  uid: string,
  askId: string | undefined,
  groupMembers?: readonly BotRef[]
): AskRead | null {
  const [state, setState] = useState<{ key: string; read: AskRead } | null>(null)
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
        const result = groupMembers
          ? await showGroupBotItem(hostId, uid, groupMembers)
          : { page: await showBotItem({ hostId, id }, uid, { newest: true }), owner: undefined }
        if (live && !again && result) {
          const { page, owner } = result
          setState({ key, read: { value: botItemAskState(page.item, page.events, askId), owner } })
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
  const read = state?.key === key ? state.read : null
  const owner = read?.owner
  return owner && !groupMembers?.some((member) => isSameBot(member, owner)) ? null : read
}
