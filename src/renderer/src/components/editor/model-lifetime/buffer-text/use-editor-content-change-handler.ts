import { useCallback, useLayoutEffect, useRef } from 'react'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { editorBufferIdOfView } from '@/store/slices/editor/buffers/editor-buffer-views'
import { getInFlightEditorSaveContent } from '@/store/slices/editor/buffers/editor-pending-flush'
import {
  diskBaselineSignatureLength,
  getWrittenContentDiskSignature
} from '#shared/file-write/disk-baseline-signature'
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
      if (!file) {
        return
      }
      const state = useAppStore.getState()
      const liveFile = state.openFiles.find((candidate) => candidate.id === file.id)
      if (!liveFile) {
        return
      }
      setEditorDraft(file.id, content)
      applyEditorBufferText(state, file, content)
      const ignoreTrailingWhitespace = file.language === 'markdown'
      if (file.mode === 'edit') {
        const loaded = fileContentsRef.current[file.id]
        let atBaseline = isEditorContentAtBaseline(content, loaded, ignoreTrailingWhitespace)
        if (atBaseline) {
          const inFlightContent = getInFlightEditorSaveContent(editorBufferIdOfView(state, file.id))
          if (inFlightContent !== undefined && inFlightContent !== content) {
            atBaseline = false
          } else if (
            loaded &&
            liveFile.lastKnownDiskSignature !== undefined &&
            diskBaselineSignatureLength(liveFile.lastKnownDiskSignature) !== null
          ) {
            const loadedSignature = getWrittenContentDiskSignature(loaded.content)
            if (
              loadedSignature !== liveFile.lastKnownDiskSignature &&
              (content === loaded.content ||
                getWrittenContentDiskSignature(content) !== liveFile.lastKnownDiskSignature)
            ) {
              atBaseline = false
            }
          }
        }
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
