import { recoveredDraftPatches } from '@/runtime/workspace-layout/server/pure-client-desktop-overlay-diff'
import { useAppStore } from '@/store/index'
import type { PersistedOpenFile } from '../../../../../../shared/workspace-session/workspace-session-state-types'

/** Tells main that files of their own hold these texts now; its copies would open them again. */
export async function reportReopenedTexts(reopened: readonly PersistedOpenFile[]): Promise<void> {
  for (const [environmentId, patch] of recoveredDraftPatches(useAppStore.getState(), reopened)) {
    await window.api.session.savePureClientDesktopOverlay?.(environmentId, patch).catch(() => {})
  }
}
