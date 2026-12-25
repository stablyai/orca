// What a settled turn changed on the side (items, memory, an automation it saved) is said once, beside
// its reply's Copy, instead of as rows of its own. While the turn runs, and for changes with no reply to
// sit under, each keeps its own line.
import { rowDrawsNothing } from '../../../../../../src/shared/bots/bot-item-note-runs'
import { isImageOperation } from '../../../../../../src/shared/native-chat/transcript/images/native-chat-generated-image'
import {
  nativeChatBotNoteAskedItems,
  nativeChatSavedAutomationDrawsWebhookCard
} from '../../../../../../src/shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { nativeChatBotCardOf } from '../../../../../../src/shared/native-chat/bot-cards/native-chat-bot-card-kind'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatNoticeBlock } from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-notice'

/** `row`: the reply says all of it, so the row is gone. `items`: its questions stay, its other items go. */
export type MobileNativeChatEffectPlace = 'row' | 'items'

export type MobileNativeChatTurnEffects = {
  places: ReadonlyMap<number, MobileNativeChatEffectPlace>
  hidden: ReadonlySet<number>
  /** What each reply says, by its row's id. */
  byReply: ReadonlyMap<string, readonly NativeChatMessage[]>
}

const NONE: MobileNativeChatTurnEffects = {
  places: new Map(),
  hidden: new Set(),
  byReply: new Map()
}

function effectPlace(message: NativeChatMessage): MobileNativeChatEffectPlace | null {
  const note = message.botItemNote
  if (note) {
    if (note.by !== 'bot' || note.run) {
      return null
    }
    const asked = new Set(nativeChatBotNoteAskedItems(note).map((item) => item.uid))
    return asked.size === 0
      ? 'row'
      : note.entries.some((entry) => !asked.has(entry.uid))
        ? 'items'
        : null
  }
  const saved = message.automationSaved
  if (saved) {
    // A wait shows its own state, and a webhook card its URL. A replaced card says only what was saved.
    return saved.automation.once || nativeChatSavedAutomationDrawsWebhookCard(saved) ? null : 'row'
  }
  const notice = message.role === 'system' ? nativeChatNoticeBlock(message.blocks) : undefined
  // A tidy-up runs on its own, and a soul or memory your message brought was changed before the turn:
  // neither is the reply's doing.
  return notice && nativeChatBotCardOf(notice)?.kind === 'memoryUpdated' ? 'row' : null
}

/** `replies`: the rows that draw Copy, which are each settled turn's last words. */
export function mobileNativeChatTurnEffects(
  rows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  replies: ReadonlySet<number>
): MobileNativeChatTurnEffects {
  const replyOf = new Map<string, number>()
  for (const index of replies) {
    const key = turnKeys[index]
    if (key !== undefined) {
      replyOf.set(key, Math.max(index, replyOf.get(key) ?? -1))
    }
  }
  // A reply that more work or a failure follows, and an image being made, can fold away with the turn,
  // so neither can speak for it.
  const last = new Map<string, number>()
  rows.forEach((row, index) => {
    const key = turnKeys[index]
    if (key !== undefined && !effectPlace(row) && !row.botItemNote && !rowDrawsNothing(row)) {
      last.set(key, index)
    }
  })
  for (const [key, index] of replyOf) {
    if (last.get(key) !== index || rows[index]!.blocks.some(isImageOperation)) {
      replyOf.delete(key)
    }
  }
  const places = new Map<number, MobileNativeChatEffectPlace>()
  const hidden = new Set<number>()
  const byReply = new Map<string, NativeChatMessage[]>()
  /** The reply this row directly follows, past other effects of it. */
  let after: number | null = null
  rows.forEach((row, index) => {
    const place = effectPlace(row)
    const key = turnKeys[index]
    // Orca writes some of these just after the turn ends, outside it.
    const reply = place ? (key === undefined ? after : (replyOf.get(key) ?? null)) : null
    if (!place || reply === null) {
      after = key !== undefined && replyOf.get(key) === index ? index : null
      return
    }
    places.set(index, place)
    if (place === 'row') {
      hidden.add(index)
    }
    const id = rows[reply]!.id
    byReply.set(id, [...(byReply.get(id) ?? []), row])
  })
  return places.size === 0 ? NONE : { places, hidden, byReply }
}
