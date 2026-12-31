// A bot turn's item notes draw as one Items card where its first note sat, each item once as it ended:
// In progress then Done reads Done. The later notes draw nothing.
import type { BotItemNoteView } from '../../../../../../src/shared/bots/items/bot-item-note'
import { foldBotItemNotes } from '../../../../../../src/shared/bots/items/bot-item-note-runs'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'

const hiddenRows = new WeakMap<NativeChatMessage, NativeChatMessage>()
const mergedRows = new WeakMap<
  NativeChatMessage,
  { members: readonly NativeChatMessage[]; row: NativeChatMessage }
>()

function hidden(message: NativeChatMessage): NativeChatMessage {
  let row = hiddenRows.get(message)
  if (!row) {
    row = { ...message, blocks: [], botItemNote: undefined }
    hiddenRows.set(message, row)
  }
  return row
}

/** The first note carrying every member's entries, the same object while its members are. */
function merged(rows: readonly NativeChatMessage[], indices: readonly number[]): NativeChatMessage {
  const first = rows[indices[0]!]!
  const last = mergedRows.get(first)
  if (
    last &&
    last.members.length === indices.length &&
    last.members.every((member, index) => member === rows[indices[index]!])
  ) {
    return last.row
  }
  const members = indices.map((index) => rows[index]!)
  const note = first.botItemNote!
  const row = {
    ...first,
    botItemNote: {
      ...note,
      entries: members.flatMap((member) => member.botItemNote?.entries ?? [])
    }
  }
  mergedRows.set(first, { members, row })
  return row
}

function isPersonMessage(row: NativeChatMessage): boolean {
  return row.role === 'user' && !row.from && !row.automationRun
}

// Unmatched worker links keep their own line even when this turn also changes the same item.
export function groupsWithBotTurn(note: BotItemNoteView): boolean {
  return note.by === 'bot' && !note.run && note.entries.some((entry) => entry.event !== 'linked')
}

/** The shared fold, then each turn's notes as one; same length and order as `messages`. */
export function foldBotTurnNotes<T extends readonly NativeChatMessage[]>(
  messages: T,
  turnKeys: readonly (string | undefined)[],
  workingTurnKey?: string
): T | NativeChatMessage[] {
  const rows = foldBotItemNotes(messages, turnKeys, workingTurnKey)
  // foldBotItemNotes returns messages unchanged only when no row carries a botItemNote or item mail.
  if (rows === messages || rows.length < 2) {
    return rows
  }
  const groups = new Map<string, number[]>()
  let hasMerge = false
  let segment = 0
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!
    if (isPersonMessage(row)) {
      segment += 1
    }
    const note = row.botItemNote
    if (!note || !groupsWithBotTurn(note)) {
      continue
    }
    // Notes for different owning bots keep their own cards.
    const key = `${segment}|${turnKeys[index] ?? ''}|${note.owner?.botId ?? ''}`
    const indices = groups.get(key)
    if (indices) {
      indices.push(index)
      hasMerge = true
    } else {
      groups.set(key, [index])
    }
  }
  if (!hasMerge) {
    return rows
  }
  const out = rows.slice()
  for (const indices of groups.values()) {
    if (indices.length < 2) {
      continue
    }
    out[indices[0]!] = merged(rows, indices)
    for (let i = 1; i < indices.length; i += 1) {
      const index = indices[i]!
      out[index] = hidden(rows[index]!)
    }
  }
  return out
}
