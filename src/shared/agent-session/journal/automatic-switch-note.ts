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

// English only: hosts translate onward notes before writing them, so translated ones do not match.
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

const ONWARD_HOP_SUFFIX = /:[1-9]\d*$/

/** Onward switches append `:<hop>`, which pushes the id past every turn key's fixed part count. */
function hasOnwardHop(named: string): boolean {
  return !parseAgentJournalItemKey(named) && ONWARD_HOP_SUFFIX.test(named)
}

function automaticSwitchNoteTurnItemId(clientMessageId: string): string {
  const named = clientMessageId.slice(AUTOMATIC_SWITCH_NOTE_PREFIX.length)
  return parseAgentJournalItemKey(named) ? named : named.replace(ONWARD_HOP_SUFFIX, '')
}

/** Whether an Orca automatic-switch note reports a move, and whether it is an onward hop. */
export function automaticSwitchMoveNoteKind(
  item: AgentJournalRenderItem
): 'first' | 'onward' | null {
  if (item.body.kind !== 'status' || !readAutomaticSwitchMove(item.itemId, item.body.text)) {
    return null
  }
  const identity = parseAgentJournalItemKey(item.itemId)
  if (
    identity?.provider !== 'orca' ||
    !identity.clientMessageId.startsWith(AUTOMATIC_SWITCH_NOTE_PREFIX)
  ) {
    return null
  }
  return hasOnwardHop(identity.clientMessageId.slice(AUTOMATIC_SWITCH_NOTE_PREFIX.length))
    ? 'onward'
    : 'first'
}

/** Turn item IDs whose usage-limit failure was folded into an automatic-switch move note. */
export function automaticSwitchMovedTurnItemIds(
  items: readonly AgentJournalRenderItem[]
): ReadonlySet<string> {
  const moved = new Set<string>()
  for (const item of items) {
    if (
      item.body.kind !== 'status' ||
      (!item.body.text.startsWith(MOVED_TO_PREFIX) &&
        !readAutomaticSwitchMove(item.itemId, item.body.text))
    ) {
      continue
    }
    const identity = parseAgentJournalItemKey(item.itemId)
    if (
      identity?.provider === 'orca' &&
      identity.clientMessageId.startsWith(AUTOMATIC_SWITCH_NOTE_PREFIX)
    ) {
      moved.add(automaticSwitchNoteTurnItemId(identity.clientMessageId))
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
      return readAutomaticSwitchMove(item.itemId, item.body.text)?.to === label
    }
  }
  return false
}
