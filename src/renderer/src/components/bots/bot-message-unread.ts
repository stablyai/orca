import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionTurnCompletion } from '../../../../shared/agent-session/view/agent-session-turn-completion-wire'

type Pending = { sequence: number; count: number; turn?: string }
export type ChatUnread = {
  row: string
  room?: string
  epoch: string
  retired?: string[]
  through: number
  last: number
  turn: string
  pending: Pending[]
}

export function receiveReplies(
  previous: ChatUnread | undefined,
  row: string,
  room: string | undefined,
  completion: AgentSessionTurnCompletion,
  viewed?: AgentJournalCursor
): ChatUnread | undefined {
  const { journalCursor: cursor, botReplyCount: count, outcome, quiet, turnId } = completion
  if (
    !cursor ||
    outcome !== 'success' ||
    quiet ||
    !count ||
    !Number.isSafeInteger(count) ||
    count < 1
  ) {
    return previous
  }
  const { epoch, sequence } = cursor
  if (previous?.retired?.includes(epoch)) {
    return previous
  }
  const current = previous?.epoch === epoch ? previous : undefined
  if (current && (sequence <= current.last || current.turn === turnId)) {
    return previous
  }
  const through = Math.max(current?.through ?? 0, viewed?.epoch === epoch ? viewed.sequence : 0)
  const pending = (current?.pending ?? []).filter((item) => item.sequence > through)
  if (sequence > through) {
    pending.push({ sequence, count, turn: turnId })
  }
  const retired =
    previous && !current ? [...(previous.retired ?? []), previous.epoch] : current?.retired
  return { row, room, epoch, retired, through, last: sequence, turn: turnId, pending }
}

export function readReplies(
  chat: ChatUnread,
  cursor?: AgentJournalCursor,
  current = false
): ChatUnread {
  if (cursor && cursor.epoch !== chat.epoch) {
    if (!current || chat.retired?.includes(cursor.epoch)) {
      return chat
    }
    return {
      ...chat,
      epoch: cursor.epoch,
      retired: [...(chat.retired ?? []), chat.epoch],
      through: cursor.sequence,
      last: 0,
      turn: '',
      pending: []
    }
  }
  const through = cursor?.sequence ?? chat.last
  if (through <= chat.through) {
    return chat
  }
  return { ...chat, through, pending: chat.pending.filter((item) => item.sequence > through) }
}

export function chatUnreadCount(chat: ChatUnread): number {
  return chat.pending.reduce((sum, item) => sum + item.count, 0)
}

/** A current member cursor can also cover posts the room has not loaded yet. */
export function readRoomReplies(
  chat: ChatUnread,
  cursor: AgentJournalCursor,
  shown: ReadonlySet<string>
): ChatUnread {
  if (cursor.epoch !== chat.epoch) {
    // Retire the old room without marking the new epoch's still-unloaded posts as read.
    return readReplies(chat, { epoch: cursor.epoch, sequence: 0 }, true)
  }
  const pending = chat.pending.filter((item) => {
    const turn = item.turn ?? (item.sequence === chat.last ? chat.turn : undefined)
    return item.sequence > cursor.sequence || !turn || !shown.has(turn)
  })
  return pending.length === chat.pending.length ? chat : { ...chat, pending }
}

/** Reconcile a failed write with another window's edits since the last shared snapshot. */
export function mergeUnsavedReplies(
  base: ChatUnread | undefined,
  local: ChatUnread,
  stored: ChatUnread
): ChatUnread {
  if (local.epoch !== stored.epoch) {
    return local.retired?.includes(stored.epoch) ? local : stored
  }
  const latest = local.last > stored.last ? local : stored
  const through = Math.max(local.through, stored.through)
  // Room reads remove individual turns without advancing through. A reply present in the
  // base but missing on either side was read there. New replies may have arrived on just one side.
  const original = base?.epoch === local.epoch ? base.pending.map((item) => item.sequence) : []
  const pending = new Map<number, Pending>()
  for (const item of [...local.pending, ...stored.pending]) {
    if (item.sequence > through) {
      pending.set(item.sequence, item)
    }
  }
  for (const side of [local, stored]) {
    // Each side has also observed its own last completion, even if it wasn't in the base.
    const removed = new Set([...original, side.last])
    for (const item of side.pending) {
      removed.delete(item.sequence)
    }
    for (const sequence of removed) {
      pending.delete(sequence)
    }
  }
  return {
    ...latest,
    through,
    pending: [...pending.values()].sort((a, b) => a.sequence - b.sequence)
  }
}
