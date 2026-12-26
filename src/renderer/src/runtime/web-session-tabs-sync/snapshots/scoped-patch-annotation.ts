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

function hasDirectAddressedLink(next: KeyedSnapshot, previous: KeyedSnapshot | undefined): boolean {
  const link = linkOf(next)
  if (!link) {
    return false
  }
  if ('reason' in link) {
    // Keep explicit non-addressed links (e.g. 'reordered') intact without clobbering their reason.
    return true
  }
  return previous !== undefined && link.previous.deref() === previous
}

/**
 * Host-mirror funnel: workspace and tab-keyed records keep the direct addressed provenance their
 * drafts built, so frames update those projections in O(touched); tab maps, unannotated records
 * and authoritative bulk hydrations resync wholesale.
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
    // Why: tab-map readers assume full-resync semantics (tab ids and chat views repeat across workspaces; STA-20004).
    if (isSeamTabMapField(field) || !hasDirectAddressedLink(next, previous)) {
      markFullResync(next, 'host-mirror-frame')
    }
  }
}
