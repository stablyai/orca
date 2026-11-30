/** Live activity stamps by workspace key, kept out of worktree and folder records so a stamp replaces no bucket or folder list. */
export type WorkspaceActivityStamps = Readonly<Record<string, number>>

type ActivityRow = { id: string; lastActivityAt: number }

/** A row's activity: its live stamp when newer than the persisted record, else the record. */
export function selectWorkspaceLastActivityAt(
  stamps: WorkspaceActivityStamps,
  row: ActivityRow
): number {
  const stamp = stamps[row.id]
  return stamp !== undefined && stamp > row.lastActivityAt ? stamp : row.lastActivityAt
}

/** Rows with live stamps applied; only stamped rows reallocate, and an unstamped list keeps its identity. */
export function withWorkspaceActivityStamps<T extends ActivityRow>(
  rows: T[],
  stamps: WorkspaceActivityStamps
): T[]
export function withWorkspaceActivityStamps<T extends ActivityRow>(
  rows: readonly T[],
  stamps: WorkspaceActivityStamps
): readonly T[]
export function withWorkspaceActivityStamps<T extends ActivityRow>(
  rows: readonly T[],
  stamps: WorkspaceActivityStamps
): readonly T[] {
  let result: T[] | null = null
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!
    const lastActivityAt = selectWorkspaceLastActivityAt(stamps, row)
    if (lastActivityAt !== row.lastActivityAt) {
      result ??= rows.slice()
      result[index] = { ...row, lastActivityAt }
    }
  }
  return result ?? rows
}
