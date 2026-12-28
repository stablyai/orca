import type { Worktree } from '#shared/worktree/types'

type RepoPaths = { rows: readonly Worktree[]; paths: readonly string[] }

/** Compare only replaced repo lists, keeping path references across activity updates. */
export function createWorktreePathsSelector() {
  let previous = new Map<string, RepoPaths>()
  let lastCatalog: Readonly<Record<string, readonly Worktree[]>> | undefined
  let lastPaths: Record<string, readonly string[]> | undefined
  return (catalog: Readonly<Record<string, readonly Worktree[]>>) => {
    if (catalog === lastCatalog && lastPaths) {
      return lastPaths
    }
    const next = new Map<string, RepoPaths>()
    const paths: Record<string, readonly string[]> = Object.create(null)
    for (const [id, rows] of Object.entries(catalog)) {
      const old = previous.get(id)
      const same =
        old &&
        (old.rows === rows ||
          (old.paths.length === rows.length &&
            rows.every((row, index) => row.path === old.paths[index])))
      const entry =
        old?.rows === rows ? old : { rows, paths: same ? old.paths : rows.map((row) => row.path) }
      next.set(id, entry)
      paths[id] = entry.paths
    }
    previous = next
    lastCatalog = catalog
    lastPaths = paths
    return paths
  }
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
