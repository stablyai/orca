import { snoozeOf } from './snooze/snooze-history'
import type { SavedThread } from './thread-record'

const lastUsedAt = (row: SavedThread): number =>
  Math.max(row.at, row.reopenedAt ?? 0, row.resumedAt ?? 0, row.snoozedUntil ?? 0)

function deadline(
  row: SavedThread,
  protectedFromCompletion: boolean | undefined,
  doneAfterMs: number
) {
  return row.done || row.archived || protectedFromCompletion || row.at <= 0
    ? Infinity
    : lastUsedAt(row) + doneAfterMs
}

export function completionDeadline(row: SavedThread, doneAfterMs: number) {
  return deadline(row, row.protectedFromCompletion, doneAfterMs)
}

/** What protects a thread ends with its pane, except a stop that is still unconfirmed. */
export function closedDeadline(row: SavedThread, doneAfterMs: number) {
  return deadline(row, !!row.pendingClose && row.protectedFromCompletion, doneAfterMs)
}

/** Done by inactivity. */
export function settled(row: SavedThread, completionAt: number): SavedThread {
  return {
    ...row,
    ...snoozeOf(),
    done: true,
    completionAt,
    restedAt: completionAt,
    restedFrom: lastUsedAt(row)
  }
}

export function settleInactive(row: SavedThread, now: number, doneAfterMs: number): SavedThread {
  const at = completionDeadline(row, doneAfterMs)
  return now < at ? row : settled(row, at)
}
