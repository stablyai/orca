import { recoveredDraftPatches } from '@/runtime/workspace-layout/server/pure-client-desktop-overlay-diff'
import { saveOpenDraftsNow } from '@/lib/workspace/persistence/open-draft-save'
import { shouldPersistWorkspaceSession } from '@/lib/workspace/persistence/workspace-session'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { awaitSaveOfTexts, settleSaveOfTexts } from './reopened-texts'
import type { RecoveredText } from '#shared/workspace-session/recovered-text'
import type { PersistedOpenFile } from '#shared/workspace-session/workspace-session-state-types'

const FIRST_RETRY_MS = 2_000
const LAST_RETRY_MS = 60_000

/** Tells main, once they are saved, that files of their own hold these texts now; its copies would open
 *  them again. `openedIn`: the open file of each text that is not in its file on disk yet. */
export function reportReopenedTexts(
  reopened: readonly PersistedOpenFile[],
  openedIn: ReadonlyMap<PersistedOpenFile, string> = new Map()
): void {
  if (reopened.length > 0) {
    awaitSaveOfTexts(reopened)
    void forgetOnceSaved(reopened, openedIn, FIRST_RETRY_MS)
  }
}

/** Lets go of these texts here and in the overlays of their servers. */
export async function settleSavedTexts(saved: ReadonlySet<PersistedOpenFile>): Promise<void> {
  useAppStore.getState().settleRecoveredStrandedEditorDrafts(saved)
  // The server's own sync may start later and would not know what it no longer holds.
  for (const [environmentId, patch] of recoveredDraftPatches(useAppStore.getState(), [...saved])) {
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

/** What main must hold in place of the waiting copy; nothing once the user saved or closed the file. */
function unsavedTextIn(openFileId: string | undefined): RecoveredText | undefined {
  const { openFiles, editorDrafts } = useAppStore.getState()
  const file = openFiles.find(({ id }) => id === openFileId)
  const content = file?.isDirty ? editorDrafts[file.id] : undefined
  // A paired server's file is in its overlay, whose flush already failed if main did not take it.
  return file && content !== undefined && !file.runtimeEnvironmentId
    ? { worktreeId: file.worktreeId, filePath: file.filePath, content }
    : undefined
}

/** Only after the new files are on disk: until then a crash must still find the waiting copies. */
async function forgetOnceSaved(
  texts: readonly PersistedOpenFile[],
  openedIn: ReadonlyMap<PersistedOpenFile, string>,
  retryMs: number
): Promise<void> {
  await untilSessionSaves()
  let kept = texts
  try {
    await saveOpenDraftsNow()
    const forgotten = await window.api.session.forgetRecoveredTexts?.(
      texts.map((text) => ({
        worktreeId: text.worktreeId,
        filePath: text.filePath,
        content: text.dirtyDraftContent ?? '',
        nowIn: unsavedTextIn(openedIn.get(text))
      }))
    )
    kept = forgotten ? texts.filter((_, index) => !forgotten[index]) : []
    if (kept.length > 0) {
      console.warn('[editor] main did not store every reopened unsaved text', kept.length)
    }
  } catch (error) {
    console.warn('[editor] the reopened unsaved texts are not saved yet', error)
  }
  if (kept.length > 0) {
    const nextRetryMs = Math.min(retryMs * 2, LAST_RETRY_MS)
    setTimeout(() => void forgetOnceSaved(kept, openedIn, nextRetryMs), retryMs)
  }
  const forgotten = new Set(texts.filter((text) => !kept.includes(text)))
  if (forgotten.size > 0) {
    await settleSavedTexts(forgotten)
    settleSaveOfTexts(forgotten)
  }
}
