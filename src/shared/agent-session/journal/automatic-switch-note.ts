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

export type AutomaticSwitchMove = { from?: string; to: string }

const ONWARD_MOVED = /^(.+) isn't signed in\. Switched to (.+)\.$/

/** The move an Orca automatic-switch note reports; its notes on why a chat stayed are not moves. */
export function readAutomaticSwitchMove(
  itemId: string | undefined,
  text: string
): AutomaticSwitchMove | null {
  const identity = itemId === undefined ? null : parseAgentJournalItemKey(itemId)
  if (
    identity?.provider !== 'orca' ||
    !identity.clientMessageId.startsWith(AUTOMATIC_SWITCH_NOTE_PREFIX)
  ) {
    return null
  }
  if (text.startsWith(MOVED_TO_PREFIX) && text.endsWith('.')) {
    return { to: text.slice(MOVED_TO_PREFIX.length, -1) }
  }
  const onward = ONWARD_MOVED.exec(text)
  return onward ? { from: onward[1], to: onward[2] } : null
}

export function automaticSwitchMovedTurnItemId(item: AgentJournalRenderItem): string | undefined {
  if (item.body.kind !== 'status' || !item.body.text.startsWith(MOVED_TO_PREFIX)) {
    return undefined
  }
  const identity = parseAgentJournalItemKey(item.itemId)
  return identity?.provider === 'orca' &&
    identity.clientMessageId.startsWith(AUTOMATIC_SWITCH_NOTE_PREFIX)
    ? identity.clientMessageId.slice(AUTOMATIC_SWITCH_NOTE_PREFIX.length)
    : undefined
}

/** Turn item IDs whose usage-limit failure was folded into a "Moved to <account>." note. */
export function automaticSwitchMovedTurnItemIds(
  items: readonly AgentJournalRenderItem[]
): ReadonlySet<string> {
  const moved = new Set<string>()
  for (const item of items) {
    const id = automaticSwitchMovedTurnItemId(item)
    if (id) {
      moved.add(id)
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
