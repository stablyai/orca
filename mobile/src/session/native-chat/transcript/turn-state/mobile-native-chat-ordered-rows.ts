import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { NativeChatResolvedPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-resolution-receipt'
import {
  nativeChatTurnMembership,
  type NativeChatTurnJournal
} from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-membership'
import { nativeChatRowsInDrawOrder } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-grouping'
import { briefNativeChatRows } from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-brief-activity'
import { foldBotItemNotes } from '../../../../../../src/shared/bots/bot-item-note-runs'

const NO_TURN_KEYS: readonly undefined[] = []

export function mobileNativeChatOrderedRows(
  messages: readonly NativeChatMessage[],
  turnJournal: NativeChatTurnJournal | null,
  enabled: boolean,
  brief: boolean,
  receipts?: ReadonlyMap<string, NativeChatResolvedPrompt> | null
) {
  if (!enabled) {
    return {
      activity: undefined,
      update: undefined,
      rows: foldBotItemNotes(messages),
      turnKeys: NO_TURN_KEYS,
      liveTurnKey: undefined,
      unresolvedRowIds: undefined,
      partialTurnKey: undefined
    }
  }
  const membership = nativeChatTurnMembership(messages, turnJournal)
  const turnKeys = nativeChatRowsInDrawOrder(membership.turnKeys, membership.drawOrder)
  const ordered = {
    messages: nativeChatRowsInDrawOrder(messages, membership.drawOrder),
    turnKeys
  }
  const shown = brief
    ? briefNativeChatRows(ordered, membership.liveTurnKey, membership.unresolvedRowIds, receipts)
    : { ...ordered, activity: undefined, update: undefined }
  return {
    activity: shown.activity,
    update: shown.update,
    rows: foldBotItemNotes(shown.messages, shown.turnKeys),
    turnKeys: shown.turnKeys,
    liveTurnKey: membership.liveTurnKey,
    partialTurnKey: membership.partialTurnKey,
    unresolvedRowIds: membership.unresolvedRowIds
  }
}
