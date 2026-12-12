// Restore held drag previews and resolve held drag-end teardown alongside main's answering move frame.

import { tabSelectionKey } from '@/store/slices/tabs/moved-tab-selection'
import { restoreDragActivationSnapshotPatch } from '@/store/slices/tabs/tabs-drag-preview-actions'
import type { AppState } from '@/store/types'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import { takeMatchingHeldDragEnds, type HeldDragEnd } from '../intents/layout-owner-pane-intents'
import { hasPatchKeys } from './workspace-layout-frame-builds'

export type FlushHeldDragEndResult = {
  heldDrags: HeldDragEnd[]
  base: AppState
  restoredDrag: Partial<AppState>
  hasRestoredDrag: boolean
}

export function restoreHeldDragEndsForFlush(
  state: AppState,
  initialBase: AppState,
  changed: readonly string[],
  cache: WorkspaceLayoutCache
): FlushHeldDragEndResult {
  const heldDrags = takeMatchingHeldDragEnds(changed, cache)
  let base = initialBase
  let restoredDrag: Partial<AppState> = {}
  let hasRestoredDrag = false
  for (const held of heldDrags) {
    if (tabSelectionKey(state, held.worktreeId) !== held.previewSelectionKey) {
      held.onSelectionSuperseded?.()
    } else if (held.snapshot) {
      const restorePatch = restoreDragActivationSnapshotPatch(base, held.worktreeId, held.snapshot)
      if (hasPatchKeys(restorePatch)) {
        restoredDrag = hasRestoredDrag ? { ...restoredDrag, ...restorePatch } : restorePatch
        base = { ...base, ...restorePatch }
        hasRestoredDrag = true
      }
    }
  }
  return { heldDrags, base, restoredDrag, hasRestoredDrag }
}

/** Apply the answering layout patch and resolve held drag-end teardowns synchronously after it. */
export function applyFlushWithHeldDragEnds(
  heldDrags: readonly HeldDragEnd[],
  applyPatch: () => void
): void {
  try {
    applyPatch()
  } finally {
    for (const held of heldDrags) {
      held.resolve()
    }
  }
}
