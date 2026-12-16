import { useCallback, useLayoutEffect, useRef } from 'react'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { DiffContent, FileContent } from '../../loading/editor-panel-content-types'
import { isEditorContentAtBaseline } from './editor-content-dirty-state'
import { isEditorBaselineRestampPending } from '../../save/queue/editor-save-disk-precondition'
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
      if (
        !file ||
        !useAppStore.getState().openFiles.some((candidate) => candidate.id === file.id)
      ) {
        return
      }
      setEditorDraft(file.id, content)
      const state = useAppStore.getState()
      applyEditorBufferText(state, file, content)
      if (isEditorBaselineRestampPending(state, file.id)) {
        markFileDirty(file.id, true)
        return
      }
      const ignoreTrailingWhitespace = file.language === 'markdown'
      if (file.mode === 'edit') {
        const loaded = fileContentsRef.current[file.id]
        const atBaseline = isEditorContentAtBaseline(content, loaded, ignoreTrailingWhitespace)
        const atSavedText =
          atBaseline &&
          (!ignoreTrailingWhitespace || isEditorContentAtBaseline(content, loaded, false))
        markFileDirty(file.id, !atBaseline)
        // Why: back at the saved text, a kept draft could later restore stale text into the model.
        if (atSavedText) {
          clearEditorDraft(file.id)
        }
        return
      }
      const diffContent = diffContentsRef.current[file.id]
      markFileDirty(
        file.id,
        !isEditorContentAtBaseline(content, diffContent, ignoreTrailingWhitespace)
      )
    },
    [clearEditorDraft, markFileDirty, setEditorDraft]
  )
}
