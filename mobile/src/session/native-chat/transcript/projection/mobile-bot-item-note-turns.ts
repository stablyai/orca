// A bot turn's item notes draw as one Items card where its first note sat, each item once as it ended:
// In progress then Done reads Done. The later notes draw nothing.
import { foldBotItemNotes } from '../../../../../../src/shared/bots/bot-item-note-runs'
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
function merged(members: readonly NativeChatMessage[]): NativeChatMessage {
  const first = members[0]!
  const last = mergedRows.get(first)
  if (
    last &&
    last.members.length === members.length &&
    last.members.every((member, index) => member === members[index])
  ) {
    return last.row
  }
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

/** The shared fold, then each turn's notes as one; same length and order as `messages`. */
export function foldBotTurnNotes<T extends readonly NativeChatMessage[]>(
  messages: T,
  turnKeys: readonly (string | undefined)[]
): T | NativeChatMessage[] {
  const rows = foldBotItemNotes(messages, turnKeys)
  const groups = new Map<string, number[]>()
  let segment = 0
  rows.forEach((row, index) => {
    if (isPersonMessage(row)) {
      segment++
    }
    const note = row.botItemNote
    if (note?.by !== 'bot' || note.run) {
      return
    }
    // Notes for different owning bots keep their own cards.
    const key = `${segment}|${turnKeys[index] ?? ''}|${note.owner?.botId ?? ''}`
    groups.set(key, [...(groups.get(key) ?? []), index])
  })
  let out: NativeChatMessage[] | null = null
  for (const indices of groups.values()) {
    if (indices.length < 2) {
      continue
    }
    out ??= [...rows]
    out[indices[0]!] = merged(indices.map((index) => rows[index]!))
    for (const index of indices.slice(1)) {
      out[index] = hidden(rows[index]!)
    }
  }
  return out ?? rows
}
