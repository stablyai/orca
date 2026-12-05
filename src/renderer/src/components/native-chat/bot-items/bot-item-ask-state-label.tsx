// Where a past ask in a bot chat stands, read from its item's newest events: re-read when the bot's
// items change, so an answer given in Items shows on the chat's row. A waiting ask keeps its Needs
// you chip; a resolved one gets a quiet label.
import { useEffect, useState } from 'react'
import { useAppStore } from '@/store'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useBotForWorkspace } from '@/components/bots/bot-workspace'
import { showBotItem } from '@/components/bots/items/use-bot-items'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import {
  botItemAskState,
  type BotItemAskState
} from '../../../../../shared/bots/bot-item-question-answers'
import type { BotItemNoteView } from '../../../../../shared/bots/bot-item-note'
import type { BotItemNoteLine } from '../../../../../shared/bots/bot-item-note-lines'
import { nativeChatBotNoteAskedItems } from '../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'

export type ResolvedAskState = Exclude<BotItemAskState, 'waiting'>

/** The resolved state of the one item a note's line asked about; null while it waits or is unread. */
export function useBotItemAskState(
  line: BotItemNoteLine & { kind: 'line' },
  note: BotItemNoteView | undefined
): ResolvedAskState | null {
  const uid = line.items.length === 1 ? line.items[0]!.uid : undefined
  const askId =
    uid && note
      ? nativeChatBotNoteAskedItems(note).find((ask) => ask.uid === uid)?.questionId
      : undefined
  const bot = useBotForWorkspace(useAppStore((state) => state.activeWorktreeId))
  const [state, setState] = useState<{ key: string; value: BotItemAskState } | null>(null)
  const { hostId, id } = bot ?? { hostId: null, id: null }
  const key = `${uid}:${askId}`
  useEffect(() => {
    if (!id || !uid || !askId) {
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
  const value = state?.key === key ? state.value : null
  return value === 'waiting' ? null : value
}

/** A row's accessible name, with a resolved ask's label after it. */
export function withAskState(label: string, state: ResolvedAskState | null, t: Translate): string {
  return state ? `${label} · ${askStateName(state, t)}` : label
}

function askStateName(state: ResolvedAskState, t: Translate): string {
  switch (state) {
    case 'answered':
      return t('bots.items.chat.askState.answered', 'Answered')
    case 'replaced':
      return t('bots.items.chat.askState.replaced', 'Superseded')
    case 'past':
      return t('bots.items.chat.askState.past', 'Earlier question')
  }
}

export function AskStateLabel({ state }: { state: ResolvedAskState }): React.JSX.Element {
  const t = useTranslate()
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-chat-foreground-faint">
      <span aria-hidden>·</span>
      <span>{askStateName(state, t)}</span>
    </span>
  )
}
