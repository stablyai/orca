import { useCallback, useLayoutEffect, useRef } from 'react'
import { useAppStore } from '@/store/index'
import { editorBufferIdOfView } from '@/store/slices/editor/buffers/editor-buffer-views'
import { hasPendingEditorSave } from '../../save/queue/editor-save-slots'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { DiffContent, FileContent } from '../../loading/editor-panel-content-types'
import { isEditorContentAtBaseline } from './editor-content-dirty-state'
import { applyEditorBufferText } from './editor-buffer-adapter'
import { appStoreActions } from '@/store/actions'

/** Commit loaded-content refs in layout effects: stabilize handler identity without letting discarded renders advance dirty baselines. */
export function useEditorContentChangeHandler({
  fileContents,
  diffContents
}: {
  fileContents: Record<string, FileContent>
  diffContents: Record<string, DiffContent>
}): (file: OpenFile | null, content: string) => void {
  const markFileDirty = appStoreActions.markFileDirty
  const setEditorDraft = appStoreActions.setEditorDraft
  const clearEditorDraft = appStoreActions.clearEditorDraft
  const fileContentsRef = useRef(fileContents)
  const diffContentsRef = useRef(diffContents)
  useLayoutEffect(() => {
    fileContentsRef.current = fileContents
    diffContentsRef.current = diffContents
  }, [diffContents, fileContents])

  return useCallback(
    (file: OpenFile | null, content: string) => {
      const state = useAppStore.getState()
      const live = file && state.openFiles.find((candidate) => candidate.id === file.id)
      if (!file || !live) {
        return
      }
      setEditorDraft(file.id, content)
      applyEditorBufferText(useAppStore.getState(), file, content)
      const ignoreTrailingWhitespace = file.language === 'markdown'
      const loaded =
        file.mode === 'edit' ? fileContentsRef.current[file.id] : diffContentsRef.current[file.id]
      const atBaseline = isEditorContentAtBaseline(content, loaded, ignoreTrailingWhitespace)
      // Undo can reach the old disk text while a save is replacing it.
      if (
        atBaseline &&
        live.isDirty &&
        hasPendingEditorSave(editorBufferIdOfView(state, file.id))
      ) {
        return
      }
      markFileDirty(file.id, !atBaseline)
      if (
        file.mode === 'edit' &&
        atBaseline &&
        (!ignoreTrailingWhitespace || isEditorContentAtBaseline(content, loaded, false))
      ) {
        clearEditorDraft(file.id)
      }
    },
    [clearEditorDraft, markFileDirty, setEditorDraft]
  )
}
