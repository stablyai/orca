import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionTurnCompletion } from '../../../../shared/agent-session/view/agent-session-turn-completion-wire'

type Pending = { sequence: number; count: number }
export type ChatUnread = {
  row: string
  room?: string
  epoch: string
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
  const current = previous?.epoch === epoch ? previous : undefined
  if (current && (sequence <= current.last || current.turn === turnId)) {
    return previous
  }
  const through = Math.max(current?.through ?? 0, viewed?.epoch === epoch ? viewed.sequence : 0)
  const pending = (current?.pending ?? []).filter((item) => item.sequence > through)
  if (sequence > through) {
    pending.push({ sequence, count })
  }
  return { row, room, epoch, through, last: sequence, turn: turnId, pending }
}

export function readReplies(chat: ChatUnread, cursor?: AgentJournalCursor): ChatUnread {
  if (cursor && cursor.epoch !== chat.epoch) {
    return chat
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
