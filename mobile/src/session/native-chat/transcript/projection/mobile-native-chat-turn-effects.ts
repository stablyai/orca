// What a settled turn changed on the side (items, memory, an automation it saved) is said once, beside
// its reply's Copy, instead of as rows of its own. While the turn runs, and for changes with no reply to
// sit under, each keeps its own line.
import { automationHookId } from '../../../../../../src/shared/automation-event-triggers'
import { rowDrawsNothing } from '../../../../../../src/shared/bots/items/bot-item-note-runs'
import { isImageOperation } from '../../../../../../src/shared/native-chat/transcript/images/native-chat-generated-image'
import { nativeChatBotNoteAskedItems } from '../../../../../../src/shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { nativeChatBotCardOf } from '../../../../../../src/shared/native-chat/bot-cards/native-chat-bot-card-kind'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatNoticeBlock } from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-notice-block'
import { groupsWithBotTurn } from './mobile-bot-item-note-turns'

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
    if (!groupsWithBotTurn(note)) {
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
    // A wait shows its own state, and a webhook its URL.
    return saved.automation.once || automationHookId(saved.automation) ? null : 'row'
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
  if (replies.size === 0 || turnKeys.length === 0) {
    return NONE
  }
  const places = new Map<number, MobileNativeChatEffectPlace>()
  rows.forEach((row, index) => {
    const place = effectPlace(row)
    if (place) {
      places.set(index, place)
    }
  })
  if (places.size === 0) {
    return NONE
  }
  // Work or failure after a reply can fold the reply away. Image operations can fold away too.
  const replyOf = new Map<string, number | null>()
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const key = turnKeys[index]
    if (key === undefined || replyOf.has(key)) {
      continue
    }
    const row = rows[index]!
    const reply = replies.has(index)
    const visible = !places.has(index) && !row.botItemNote && !rowDrawsNothing(row)
    if (reply || visible) {
      replyOf.set(key, reply && visible && !row.blocks.some(isImageOperation) ? index : null)
    }
  }
  const hidden = new Set<number>()
  const byReply = new Map<string, NativeChatMessage[]>()
  /** The reply this row directly follows, past other effects of it. */
  let after: number | null = null
  rows.forEach((row, index) => {
    const place = places.get(index)
    const key = turnKeys[index]
    if (!place) {
      after = key !== undefined && replyOf.get(key) === index ? index : null
      return
    }
    // Orca writes some of these just after the turn ends, outside it.
    const reply = key === undefined ? after : (replyOf.get(key) ?? null)
    if (reply === null) {
      places.delete(index)
      after = null
      return
    }
    if (place === 'row') {
      hidden.add(index)
    }
    const id = rows[reply]!.id
    const group = byReply.get(id)
    if (group) {
      group.push(row)
    } else {
      byReply.set(id, [row])
    }
  })
  return places.size === 0 ? NONE : { places, hidden, byReply }
}
