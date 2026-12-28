import type { Worktree } from '#shared/worktree/types'

const pathsByRows = new WeakMap<readonly Worktree[], string>()

/** A repo's worktree folders as one string, so activity in a worktree leaves it equal. */
export function worktreePathsKey(rows: readonly Worktree[] | undefined): string {
  if (!rows?.length) {
    return ''
  }
  let key = pathsByRows.get(rows)
  if (key === undefined) {
    key = rows
      .map(({ path }) => path)
      .toSorted()
      .join('\0')
    pathsByRows.set(rows, key)
  }
  return key
}

/** The same for every repo's worktrees. */
export function allWorktreePathsKey(
  worktreesByRepo: Readonly<Record<string, readonly Worktree[]>>
): string {
  return Object.values(worktreesByRepo).map(worktreePathsKey).filter(Boolean).join('\0')
}

/** What a list of places to start in shows; activity and unread marks are left out. */
const PLACE_FIELDS = [
  'id',
  'hostId',
  'runtimeOwnerEnvironmentId',
  'path',
  'branch',
  'displayName',
  'isMainWorktree',
  'isArchived',
  'isBare'
] as const satisfies readonly (keyof Worktree)[]

function samePlaces(before: readonly Worktree[], after: readonly Worktree[]): boolean {
  return (
    before.length === after.length &&
    before.every((row, index) => {
      const next = after[index]
      return (
        row === next ||
        (PLACE_FIELDS.every((field) => row[field] === next[field]) &&
          Boolean(row.botOwner) === Boolean(next.botOwner) &&
          Boolean(row.orchestrationProvenance) === Boolean(next.orchestrationProvenance))
      )
    })
  )
}

/** Keeps the last rows while only their activity changes. */
export function createPlaceRowsSelector(): (rows: readonly Worktree[]) => readonly Worktree[] {
  let kept: readonly Worktree[] | undefined
  return (rows) => {
    if (!kept || !samePlaces(kept, rows)) {
      kept = rows
    }
    return kept
  }
}
