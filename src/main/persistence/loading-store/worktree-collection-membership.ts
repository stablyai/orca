import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'

function liveCollectionIds(state: PersistedState): ReadonlySet<string> {
  return new Set((state.collections ?? []).map((collection) => collection.id))
}

/** Canonical membership: deduped live ids; empty drops the key so [] is never persisted. */
function normalizeMembership(meta: WorktreeMeta, live: ReadonlySet<string>): void {
  const raw: unknown = meta.collectionIds
  const ids = new Set(
    Array.isArray(raw)
      ? raw.filter((id): id is string => typeof id === 'string' && live.has(id))
      : []
  )
  if (ids.size > 0) {
    meta.collectionIds = [...ids]
  } else {
    delete meta.collectionIds
  }
}

/** Why: single chokepoint for every membership writer (IPC updateMeta, worktree.set RPC). */
export function normalizeWrittenCollectionIds(state: PersistedState, updated: WorktreeMeta): void {
  if ('collectionIds' in updated) {
    normalizeMembership(updated, liveCollectionIds(state))
  }
}

/** Drops memberships of deleted collections; returns whether load must rewrite the profile. */
export function pruneCollectionMemberships(state: PersistedState): boolean {
  const live = liveCollectionIds(state)
  // Why: one row object can back both maps, and warm saves memoize rows by reference, so a
  // changed row is replaced (once, everywhere it appears) instead of edited in place.
  const replacements = new Map<WorktreeMeta, WorktreeMeta>()
  let changed = false
  for (const rows of [state.worktreeMeta, state.worktreeMetaByIdentity]) {
    for (const [key, meta] of Object.entries(rows ?? {})) {
      // Why: corrupt non-object entries are dropped later by the worktreeMeta normalizer.
      if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) {
        continue
      }
      if (!('collectionIds' in meta)) {
        continue
      }
      let next = replacements.get(meta)
      if (!next) {
        const raw: unknown = meta.collectionIds
        const pruned = { ...meta }
        normalizeMembership(pruned, live)
        const ids = pruned.collectionIds
        // Why: any delta (dropped key, dedupe, reorder at equal length) must persist or it recurs.
        const differs =
          !Array.isArray(raw) ||
          ids?.length !== raw.length ||
          !ids.every((id, index) => id === raw[index])
        next = differs ? pruned : meta
        replacements.set(meta, next)
      }
      if (next !== meta && rows) {
        rows[key] = next
        changed = true
      }
    }
  }
  return changed
}
