import type { MessagePriority } from '../orchestration-records'

/** Drain urgent mail before high before normal, preserving FIFO sequence within each tier. */
export const MESSAGE_PRIORITY_ORDER_SQL =
  "CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 ELSE 2 END, sequence ASC"

export function messagePriorityRank(priority: MessagePriority | string | undefined): number {
  switch (priority) {
    case 'urgent':
      return 0
    case 'high':
      return 1
    default:
      return 2
  }
}

export function compareMessagesByPriorityThenSequence(
  a: { priority: MessagePriority | string; sequence: number },
  b: { priority: MessagePriority | string; sequence: number }
): number {
  const rankDiff = messagePriorityRank(a.priority) - messagePriorityRank(b.priority)
  return rankDiff !== 0 ? rankDiff : a.sequence - b.sequence
}
