import { useEffect, useMemo, useState } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import type { WorktreePurgeTarget } from '@/store/slices/worktrees/teardown/purge/worktree-purge-target'
import { worktreePurgeClosedFileIds } from '@/store/slices/worktrees/teardown/purge/worktree-purge-closed-files'
import {
  flushRemovalPendingEdits,
  lastViewUnsavedFiles
} from '@/lib/editor/unsaved-files/removal-unsaved-editor-files'
import { runAfterEditorFramesFlush } from '@/store/slices/editor/buffers/editor-pending-flush'
import {
  listOtherWindowUnsavedFiles,
  NO_UNSAVED_FILES,
  type RemovalUnsavedFile
} from './other-window-unsaved-files'

function collectRemovalUnsavedFiles(
  openFiles: AppState['openFiles'],
  editorDrafts: AppState['editorDrafts'],
  targets: readonly WorktreePurgeTarget[]
): ReturnType<typeof lastViewUnsavedFiles> {
  const state = { ...useAppStore.getState(), openFiles, editorDrafts }
  return lastViewUnsavedFiles(state, worktreePurgeClosedFileIds(state, targets))
}

/** Files other windows hold unsaved, listed again when the user comes back from one. */
function useOtherWindowUnsavedFiles(
  targets: readonly WorktreePurgeTarget[],
  enabled: boolean
): readonly RemovalUnsavedFile[] {
  const [files, setFiles] = useState(NO_UNSAVED_FILES)

  useEffect(() => {
    if (!enabled) {
      return
    }
    let current = true
    const list = (): void => {
      listOtherWindowUnsavedFiles(targets).then(
        (listed) => {
          if (current) {
            setFiles(listed)
          }
        },
        (error: unknown) => console.warn('[editor] listing unsaved files elsewhere failed', error)
      )
    }
    list()
    window.addEventListener('focus', list)
    return () => {
      current = false
      window.removeEventListener('focus', list)
    }
  }, [enabled, targets])

  return files
}

/** Unsaved editor files a removal would discard. Memoize targets so the set stays stable. */
export function useRemovalUnsavedFiles(
  targets: readonly WorktreePurgeTarget[],
  enabled: boolean
): readonly RemovalUnsavedFile[] {
  const elsewhere = useOtherWindowUnsavedFiles(targets, enabled)
  const openFiles = useAppStoreKey('openFiles', (openFiles) => (enabled ? openFiles : null))
  const editorDrafts = useAppStoreKey('editorDrafts', (editorDrafts) =>
    enabled ? editorDrafts : null
  )

  useEffect(() => {
    if (enabled) {
      // Flush delayed typing so this list includes the latest unsaved drafts.
      const state = useAppStore.getState()
      const fileIds = worktreePurgeClosedFileIds(state, targets)
      flushRemovalPendingEdits(state, fileIds)
      // Custom editor frames answer asynchronously; the list re-renders when their edits land.
      runAfterEditorFramesFlush(state, fileIds, () => {})
    }
  }, [enabled, targets])

  return useMemo(() => {
    if (!openFiles || !editorDrafts) {
      return []
    }
    return [
      ...collectRemovalUnsavedFiles(openFiles, editorDrafts, targets),
      ...elsewhere.filter((file) => targets.some((target) => target.id === file.worktreeId))
    ]
  }, [editorDrafts, elsewhere, openFiles, targets])
}
