import type { AppState } from '../../../store/types'
import {
  linkOf,
  markFullResync,
  type KeyedSnapshot
} from '../../../store/record-transitions/keyed-record-transitions'
import {
  isSeamTabMapField,
  markPatchFullResync,
  SEAM_SCOPED_TAB_RECORD_FIELDS,
  SEAM_TAB_MAP_FIELDS,
  SEAM_WORKSPACE_RECORD_FIELDS
} from '../../../store/workspace-layout/seam-record-fields'

const SEAM_TRACKED_FIELDS = [
  ...SEAM_TAB_MAP_FIELDS,
  ...SEAM_WORKSPACE_RECORD_FIELDS,
  ...SEAM_SCOPED_TAB_RECORD_FIELDS
] as const

/** Bulk authoritative inventories touching at least this many workspaces resync wholesale. */
export const HOST_MIRROR_BULK_RESYNC_WORKSPACE_THRESHOLD = 128

function hasDirectAddressedLink(
  field: (typeof SEAM_TRACKED_FIELDS)[number],
  next: KeyedSnapshot,
  previous: KeyedSnapshot | undefined
): boolean {
  const link = linkOf(next)
  if (!link) {
    return false
  }
  if ('reason' in link) {
    // Keep explicit non-addressed links (e.g. 'reordered') intact without clobbering their reason.
    return true
  }
  if (!previous || link.previous.deref() !== previous) {
    return false
  }
  return !isSeamTabMapField(field) || link.tabIds !== undefined
}

/**
 * Host-mirror funnel: preserve direct addressed provenance built by presentation drafts so
 * streaming frames update projections in O(touched), falling back to full-resync only for
 * genuine authoritative bulk hydrations or unannotated records.
 */
export function markHostMirrorPatchFullResync(
  state: Partial<AppState>,
  patch: Partial<AppState>,
  options?: { authoritativeBulk?: boolean }
): void {
  if (patch === state) {
    return
  }
  if (options?.authoritativeBulk) {
    markPatchFullResync(patch, 'host-mirror-frame', state)
    return
  }
  for (const field of SEAM_TRACKED_FIELDS) {
    const next = patch[field]
    const previous = state[field]
    if (!next || next === previous) {
      continue
    }
    // Why: chat-status readers of the chat tab map assume full-resync semantics (shared views, repeated legacy ids).
    if (field === 'unifiedTabsByWorktree' || !hasDirectAddressedLink(field, next, previous)) {
      markFullResync(next, 'host-mirror-frame')
    }
  }
}
