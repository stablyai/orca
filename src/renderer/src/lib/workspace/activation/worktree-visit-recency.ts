import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  composeWorktreeHostIdentity,
  getWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity
} from '../../../../../shared/worktree/host-qualified-identity'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { recordDraft } from '../../../store/record-transitions/keyed-record-transitions'
import type { Worktree } from '../../../../../shared/worktree/types'

/** The persisted focus-recency map is host-qualified for new writes. */
export type WorktreeVisitOwner = Pick<Worktree, 'id' | 'hostId'>

/** Prefer host-qualified recency; bare keys preserve older sessions without overriding newer host-specific visits. */
export function getWorktreeVisitTimestamp(
  timestamps: Readonly<Record<string, number>> | undefined,
  worktree: WorktreeVisitOwner
): number | undefined {
  if (!timestamps) {
    return undefined
  }
  const qualified = timestamps[getWorktreeHostIdentity(worktree)]
  return qualified ?? timestamps[worktree.id]
}

/**
 * Key used for a newly stamped visit. Unknown-host rows keep the legacy bare
 * key because there is no safe host qualification to persist; once a row has
 * host evidence, all new writes use the canonical `${host}|${id}` form.
 */
export function getWorktreeVisitKey(worktreeId: string, hostId?: ExecutionHostId): string {
  return hostId ? composeWorktreeHostIdentity(hostId, worktreeId) : worktreeId
}

/**
 * Decode only keys that use the canonical host-qualified shape. Bare legacy
 * ids are returned unchanged, including ids that happen to contain `|`.
 */
export function getWorktreeIdFromVisitKey(key: string): string {
  const separator = key.indexOf('|')
  if (separator === -1) {
    return key
  }
  // Empty/known host prefixes identify qualified keys; legacy raw IDs can themselves contain |.
  if (isWorktreeHostIdentity(key)) {
    return getWorktreeIdFromHostIdentity(key)
  }
  return key
}

/** Remove all recency entries belonging to one or more raw worktree ids. */
export function removeWorktreeVisitEntries(
  timestamps: Readonly<Record<string, number>>,
  worktreeIds: ReadonlySet<string>,
  hostId?: ExecutionHostId
): Record<string, number> {
  return removeWorktreeVisitEntriesForTargets(
    timestamps,
    [...worktreeIds].map((id) => ({ id, hostId }))
  )
}

/**
 * Remove recency for bulk purge targets. A host-qualified target only removes
 * that host's key; an unknown-host target deliberately retains the legacy
 * raw-id behavior because no owner can safely be inferred.
 */
export function removeWorktreeVisitEntriesForTargets(
  timestamps: Readonly<Record<string, number>>,
  targets: readonly WorktreeVisitOwner[]
): Record<string, number> {
  const qualified = new Set<string>()
  const legacyIds = new Set<string>()
  for (const target of targets) {
    if (target.hostId) {
      qualified.add(getWorktreeVisitKey(target.id, target.hostId))
    } else {
      legacyIds.add(target.id)
    }
  }
  if (ORCA_LAYOUT_OWNER_IS_MAIN) {
    const draft = recordDraft(timestamps)
    for (const key of Object.keys(timestamps)) {
      const rawId = getWorktreeIdFromVisitKey(key)
      if (qualified.has(key) || legacyIds.has(rawId)) {
        draft.delete(key)
      }
    }
    return draft.finish()
  }
  let changed = false
  const next: Record<string, number> = {}
  for (const [key, timestamp] of Object.entries(timestamps)) {
    const rawId = getWorktreeIdFromVisitKey(key)
    if (qualified.has(key) || legacyIds.has(rawId)) {
      changed = true
      continue
    }
    next[key] = timestamp
  }
  return changed ? next : timestamps
}

/** Drop visit timestamps for a removed repo's worktrees (using recordDraft under main-owned layout). */
export function pruneRepoVisitTimestamps(
  timestamps: Record<string, number>,
  shouldRemove: (key: string, rawWorktreeId: string) => boolean
): Record<string, number> {
  if (ORCA_LAYOUT_OWNER_IS_MAIN) {
    const draft = recordDraft(timestamps)
    for (const id of Object.keys(timestamps)) {
      if (shouldRemove(id, getWorktreeIdFromVisitKey(id))) {
        draft.delete(id)
      }
    }
    return draft.finish()
  }
  let next = timestamps
  for (const id of Object.keys(timestamps)) {
    if (shouldRemove(id, getWorktreeIdFromVisitKey(id))) {
      if (next === timestamps) {
        next = { ...timestamps }
      }
      delete next[id]
    }
  }
  return next
}

/**
 * Move one host's recency to another host when the same workspaces now live there (an SSH host
 * converted to its managed server). Bare legacy keys and other hosts are untouched; a collision
 * keeps the newer visit.
 */
export function rekeyWorktreeVisitHost(
  timestamps: Readonly<Record<string, number>>,
  fromHostId: ExecutionHostId,
  toHostId: ExecutionHostId
): Readonly<Record<string, number>> {
  const prefix = `${fromHostId}|`
  if (!Object.keys(timestamps).some((key) => key.startsWith(prefix))) {
    return timestamps
  }
  const next: Record<string, number> = {}
  for (const [key, timestamp] of Object.entries(timestamps)) {
    const target = key.startsWith(prefix)
      ? composeWorktreeHostIdentity(toHostId, getWorktreeIdFromHostIdentity(key))
      : key
    next[target] = Math.max(next[target] ?? timestamp, timestamp)
  }
  return next
}
