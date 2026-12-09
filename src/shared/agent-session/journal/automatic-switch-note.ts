// Shared wording and identity for Orca's automatic-switch journal notes so main and renderer stay in sync.

import { parseAgentJournalItemKey } from './agent-session-journal-item-key'
import type { AgentJournalRenderItem } from './agent-session-journal-types'

const AUTOMATIC_SWITCH_NOTE_PREFIX = 'automatic-switch:'
const MOVED_TO_PREFIX = 'Moved to '

export function automaticSwitchNoteClientMessageId(turnItemId: string): string {
  return `${AUTOMATIC_SWITCH_NOTE_PREFIX}${turnItemId}`
}

export function automaticSwitchMovedToSentence(accountLabel: string): string {
  return `${MOVED_TO_PREFIX}${accountLabel}.`
}

/** Turn item IDs whose usage-limit cut an Orca "Moved to <account>." note moved to another account. */
export function automaticSwitchMovedTurnItemIds(
  items: readonly AgentJournalRenderItem[]
): ReadonlySet<string> {
  const moved = new Set<string>()
  for (const item of items) {
    if (item.body.kind !== 'status' || !item.body.text.startsWith(MOVED_TO_PREFIX)) {
      continue
    }
    const identity = parseAgentJournalItemKey(item.itemId)
    if (
      identity?.provider === 'orca' &&
      identity.clientMessageId.startsWith(AUTOMATIC_SWITCH_NOTE_PREFIX)
    ) {
      moved.add(identity.clientMessageId.slice(AUTOMATIC_SWITCH_NOTE_PREFIX.length))
    }
  }
  return moved
}

/** True when this chat's latest Orca automatic-switch note moved it to `accountLabel`. */
export function didLatestAutomaticSwitchMoveTo(
  items: readonly AgentJournalRenderItem[] | undefined,
  accountLabel: string | undefined
): boolean {
  const label = accountLabel?.trim()
  if (!label || !items?.length) {
    return false
  }
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]
    if (item.body.kind !== 'status') {
      continue
    }
    const identity = parseAgentJournalItemKey(item.itemId)
    if (
      identity?.provider === 'orca' &&
      identity.clientMessageId.startsWith(AUTOMATIC_SWITCH_NOTE_PREFIX)
    ) {
      return item.body.text === automaticSwitchMovedToSentence(label)
    }
  }
  return false
}
