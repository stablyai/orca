// Shared wording and identity for Orca's automatic-switch journal notes so main and renderer stay in sync.

import { parseAgentJournalItemKey } from './agent-session-journal-item-key'
import type { AgentJournalRenderItem } from './agent-session-journal-types'

const AUTOMATIC_SWITCH_NOTE_PREFIX = 'automatic-switch:'
const AUTOMATIC_SWITCH_MOVE_PREFIX = 'automatic-switch:moved:'
const MOVED_TO_PREFIX = 'Moved to '

export function automaticSwitchNoteClientMessageId(turnItemId: string): string {
  return `${AUTOMATIC_SWITCH_NOTE_PREFIX}${turnItemId}`
}

export function automaticSwitchMoveClientMessageId(turnItemId: string): string {
  return `${AUTOMATIC_SWITCH_MOVE_PREFIX}${turnItemId}`
}

export function automaticSwitchMovedToSentence(accountLabel: string): string {
  return `${MOVED_TO_PREFIX}${accountLabel}.`
}

export type AutomaticSwitchMove = { from?: string; to: string }

// Hosts write a stable sentence. Each client localizes the divider.
const ONWARD_MOVED = /^(.+) isn't signed in\. Switched to (.+)\.$/

function readMove(text: string): AutomaticSwitchMove | null {
  if (text.startsWith(MOVED_TO_PREFIX) && text.endsWith('.')) {
    return { to: text.slice(MOVED_TO_PREFIX.length, -1) }
  }
  const onward = ONWARD_MOVED.exec(text)
  return onward ? { from: onward[1], to: onward[2] } : null
}

/** An automatic-switch note can explain a move or why this chat stayed put. */
export function readAutomaticSwitchNote(itemId: string | undefined, text: string) {
  if (!itemId?.startsWith('orca:')) {
    return null
  }
  const identity = parseAgentJournalItemKey(itemId)
  if (
    identity?.provider !== 'orca' ||
    !identity.clientMessageId.startsWith(AUTOMATIC_SWITCH_NOTE_PREFIX)
  ) {
    return null
  }
  // An onward hop follows a whole turn key. A Codex ordinal is part of the key itself.
  const moved = identity.clientMessageId.startsWith(AUTOMATIC_SWITCH_MOVE_PREFIX)
  const named = identity.clientMessageId.slice(
    moved ? AUTOMATIC_SWITCH_MOVE_PREFIX.length : AUTOMATIC_SWITCH_NOTE_PREFIX.length
  )
  const base = named.replace(/:[1-9]\d*$/, '')
  const onward = named !== base && parseAgentJournalItemKey(base) !== null
  return { turnItemId: onward ? base : named, onward, move: readMove(text) }
}

export function readAutomaticSwitchMove(
  itemId: string | undefined,
  text: string
): AutomaticSwitchMove | null {
  return readAutomaticSwitchNote(itemId, text)?.move ?? null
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
    const note = readAutomaticSwitchNote(item.itemId, item.body.text)
    if (note) {
      return note.move?.to === label
    }
  }
  return false
}
