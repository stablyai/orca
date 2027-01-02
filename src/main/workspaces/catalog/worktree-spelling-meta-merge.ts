/** How two metadata rows of one checkout, saved under two spellings of its path, become one. */
import { isDeepStrictEqual } from 'node:util'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import { mergeWorktreeMetaForWrite } from '../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'

// The base keeps its instance id (its lineage) and its place in the list; old ids merge (bothPriorIds).
const BASE_ONLY_FIELDS = new Set(['instanceId', 'sortOrder', 'priorWorktreeIds'])
// What discovery and passive attention write onto a checkout nobody has named, commented on or
// linked, plus the old id an earlier move in this pass stamps on it.
const BACKFILL_FIELDS = new Set([
  'lastActivityAt',
  'isUnread',
  'priorWorktreeIds',
  'instanceId',
  'hostId',
  'projectId',
  'projectHostSetupId',
  'sortOrder'
])

let defaults: Readonly<Record<string, unknown>> | undefined

/** Fields set away from their write default. */
function savedFields(meta: Partial<WorktreeMeta>): [string, unknown][] {
  defaults ??= mergeWorktreeMetaForWrite(undefined, {})
  const fresh = defaults
  return Object.entries(meta).filter(
    ([field, value]) => value !== undefined && !isDeepStrictEqual(value, fresh[field])
  )
}

/** Only what discovery writes for a checkout nobody has named, commented on or linked. */
export function isBackfillOnly(meta: Partial<WorktreeMeta>): boolean {
  return savedFields(meta).every(([field]) => BACKFILL_FIELDS.has(field))
}

/** Newer work wins and a tie keeps the listed spelling (`kept`), but what discovery fills in never
 *  beats user work: a listed row with nothing else yields, so the old one moves with its tabs. */
export function keptSpellingWins(kept: WorktreeMeta, other: Partial<WorktreeMeta>): boolean {
  return (
    !isBackfillOnly(kept) &&
    (isBackfillOnly(other) || (kept.lastActivityAt ?? 0) >= (other.lastActivityAt ?? 0))
  )
}

/** The winner's values that differ from the loser's, for a loser that must stay where it is. */
export function newerValues(
  loser: Partial<WorktreeMeta>,
  winner: Partial<WorktreeMeta>
): Partial<WorktreeMeta> {
  const current: Readonly<Record<string, unknown>> = loser
  return Object.fromEntries(
    Object.entries(winner).filter(
      ([field, value]) =>
        value !== undefined &&
        !BASE_ONLY_FIELDS.has(field) &&
        !isDeepStrictEqual(value, current[field])
    )
  )
}

/** Both rows' old ids for the row that survives: orphan reconcile and history GC match them exactly. */
export function bothPriorIds(
  survivor: Partial<WorktreeMeta>,
  other: Partial<WorktreeMeta>
): Partial<WorktreeMeta> {
  const own = survivor.priorWorktreeIds ?? []
  const ids = [...new Set([...own, ...(other.priorWorktreeIds ?? [])])]
  return ids.length > own.length ? { priorWorktreeIds: ids } : {}
}

/** The loser's fields the winner does not have at all; an explicit value, even a default, stands. */
export function absentFields(
  winner: Partial<WorktreeMeta>,
  loser: Partial<WorktreeMeta>
): Partial<WorktreeMeta> {
  const present: Readonly<Record<string, unknown>> = winner
  return Object.fromEntries(
    Object.entries(loser).filter(
      ([field, value]) =>
        value !== undefined && !BASE_ONLY_FIELDS.has(field) && present[field] === undefined
    )
  )
}

/** Carry newer activity and unread state forward when a passive/backfill row loses. */
export function newerPassiveFields(
  winner: Partial<WorktreeMeta>,
  loser: Partial<WorktreeMeta>
): Partial<WorktreeMeta> {
  const loserAt = loser.lastActivityAt ?? 0
  const winnerAt = winner.lastActivityAt ?? 0
  return {
    ...(loserAt > winnerAt ? { lastActivityAt: loserAt } : {}),
    ...(loser.isUnread && !winner.isUnread && loserAt > winnerAt ? { isUnread: true } : {})
  }
}

/** One row for two spellings of a checkout, for a move that keeps no second row: the newer work wins
 *  as above, and what the user set only on the other fills in. `kept` is the listed spelling's. */
export function mergeSpellingWorktreeMeta(
  kept: WorktreeMeta | undefined,
  other: WorktreeMeta | undefined
): WorktreeMeta | undefined {
  if (!kept || !other) {
    return kept ?? other
  }
  const [winner, loser] = keptSpellingWins(kept, other) ? [kept, other] : [other, kept]
  const instanceId = kept.instanceId ?? other.instanceId
  const set = new Set(savedFields(winner).map(([field]) => field))
  return {
    ...winner,
    ...Object.fromEntries(
      savedFields(loser).filter(
        // An old spelling's archived mark must not hide the project.
        ([field]) => !set.has(field) && !BACKFILL_FIELDS.has(field) && field !== 'isArchived'
      )
    ),
    ...newerPassiveFields(winner, loser),
    ...bothPriorIds(winner, loser),
    // The listed row is the one lineage and the sidebar order name.
    ...(instanceId ? { instanceId } : {}),
    sortOrder: kept.sortOrder
  }
}
