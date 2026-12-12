import { useEffect, type MutableRefObject } from 'react'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import {
  ORCA_EDITOR_FILE_CACHE_STALE_EVENT,
  type EditorFileCacheStaleDetail
} from '../autosave/editor-autosave'
import type { DiffContent, FileContent } from '../loading/editor-panel-content-types'
import { isEditorContentAtBaseline } from '../model-lifetime/buffer-text/editor-content-dirty-state'

type KeepBufferParams = {
  openFilesRef: MutableRefObject<OpenFile[]>
  fileContentsRef: MutableRefObject<Record<string, FileContent>>
  diffContentsRef: MutableRefObject<Record<string, DiffContent>>
}

/** Undo can reach a clean view's old loaded text while Keep reads the disk; that buffer must stay as unsaved text. */
export function useEditorKeepBufferOnCacheStale({
  openFilesRef,
  fileContentsRef,
  diffContentsRef
}: KeepBufferParams): void {
  useEffect(() => {
    const onCacheStale = (event: Event): void => {
      const detail: EditorFileCacheStaleDetail | undefined =
        event instanceof CustomEvent ? event.detail : undefined
      const file = openFilesRef.current.find((candidate) => candidate.id === detail?.fileId)
      if (!file || !detail?.keepBuffer || detail.savedContent === undefined) {
        return
      }
      const state = useAppStore.getState()
      const loaded = file.mode === 'edit' ? fileContentsRef.current[file.id] : undefined
      const diff = file.mode === 'diff' ? diffContentsRef.current[file.id] : undefined
      const loadedText = diff?.kind === 'text' ? diff.modifiedContent : loaded?.content
      if (
        loadedText === undefined ||
        loaded?.isBinary ||
        state.editorDrafts[file.id] !== undefined ||
        isEditorContentAtBaseline(
          loadedText,
          { content: detail.savedContent, isBinary: false },
          file.language === 'markdown'
        )
      ) {
        return
      }
      state.setEditorDraft(file.id, loadedText)
      state.markFileDirty(file.id, true)
    }
    window.addEventListener(ORCA_EDITOR_FILE_CACHE_STALE_EVENT, onCacheStale)
    return () => window.removeEventListener(ORCA_EDITOR_FILE_CACHE_STALE_EVENT, onCacheStale)
  }, [diffContentsRef, fileContentsRef, openFilesRef])
}
