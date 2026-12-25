import { recoveredDraftPatches } from '@/runtime/workspace-layout/server/pure-client-desktop-overlay-diff'
import { saveOpenDraftsNow } from '@/lib/workspace/persistence/open-draft-save'
import { shouldPersistWorkspaceSession } from '@/lib/workspace/persistence/workspace-session'
import { isSameUnsavedText } from '@/lib/workspace/persistence/stranded-editor-drafts'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { PersistedOpenFile } from '../../../../../../shared/workspace-session/workspace-session-state-types'

const FIRST_RETRY_MS = 2_000
const LAST_RETRY_MS = 60_000

/** Texts of this computer's main whose new files are open but not known to be saved yet. */
let awaitingSave: readonly PersistedOpenFile[] = []

/** The text has a file of its own already, so it must not open again. */
export function isReopened(draft: PersistedOpenFile): boolean {
  return awaitingSave.some((text) => isSameUnsavedText(text, draft))
}

/** Tells main that files of their own hold these texts now; its copies would open them again. */
export async function reportReopenedTexts(reopened: readonly PersistedOpenFile[]): Promise<void> {
  const own = reopened.filter((draft) => !draft.runtimeEnvironmentId)
  if (own.length > 0) {
    awaitingSave = [...awaitingSave, ...own]
    void forgetOnceSaved(own, FIRST_RETRY_MS)
  }
  for (const [environmentId, patch] of recoveredDraftPatches(useAppStore.getState(), reopened)) {
    await window.api.session.savePureClientDesktopOverlay?.(environmentId, patch).catch(() => {})
  }
}

/** Startup recovers texts before the window may save its session. */
async function untilSessionSaves(): Promise<void> {
  if (shouldPersistWorkspaceSession(useAppStore.getState())) {
    return
  }
  await new Promise<void>((resolve) => {
    const stop = subscribeAppStoreKeys(['workspaceSessionReady', 'hydrationSucceeded'], () => {
      if (shouldPersistWorkspaceSession(useAppStore.getState())) {
        stop()
        resolve()
      }
    })
  })
}

/** Only after the new files are on disk: until then a crash must still find the waiting copies. */
async function forgetOnceSaved(
  texts: readonly PersistedOpenFile[],
  retryMs: number
): Promise<void> {
  await untilSessionSaves()
  try {
    await saveOpenDraftsNow()
    await window.api.session.forgetRecoveredTexts?.(
      texts.map(({ worktreeId, filePath, dirtyDraftContent = '' }) => ({
        worktreeId,
        filePath,
        content: dirtyDraftContent
      }))
    )
  } catch (error) {
    console.warn('[editor] the reopened unsaved texts are not saved yet', error)
    setTimeout(() => void forgetOnceSaved(texts, Math.min(retryMs * 2, LAST_RETRY_MS)), retryMs)
    return
  }
  useAppStore.getState().settleRecoveredStrandedEditorDrafts(new Set(texts))
  awaitingSave = awaitingSave.filter((text) => !texts.includes(text))
}
