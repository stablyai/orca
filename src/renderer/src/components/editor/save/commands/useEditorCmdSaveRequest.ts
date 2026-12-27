import { useEffect } from 'react'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { hasEditorFrameFlush } from '@/store/slices/editor/buffers/editor-pending-flush'
import {
  ORCA_EDITOR_REQUEST_CMD_SAVE_EVENT,
  type EditorRequestCmdSaveDetail
} from '@/lib/editor/autosave/editor-autosave'
import type { FileContent } from '../../loading/editor-panel-content-types'
import { getEditorSaveTargetFile } from '../queue/editor-save-target'
import { isCodeViewTab } from '@/lib/editor/monaco/editor-code-view-tab'
import { isEditorWritableView } from '../queue/editor-save-writer-view'
import { needsFinalNewline } from '../transforms/editor-final-newline'

type UseEditorCmdSaveRequestParams = {
  activeFile: OpenFile | null
  enabled: boolean
  openFiles: OpenFile[]
  fileContents: Record<string, FileContent>
  handleSave: (content: string | undefined) => Promise<boolean>
}

export function useEditorCmdSaveRequest({
  activeFile,
  enabled,
  openFiles,
  fileContents,
  handleSave
}: UseEditorCmdSaveRequestParams): void {
  useEffect(() => {
    if (!enabled) {
      return
    }
    const handler = (event: Event): void => {
      if (
        !activeFile ||
        (event as CustomEvent<EditorRequestCmdSaveDetail>).detail?.fileId !== activeFile.id
      ) {
        return
      }
      const targetFile = getEditorSaveTargetFile(activeFile, openFiles)
      if (!targetFile) {
        return
      }
      // Read-only Markdown previews still save their source record’s current draft.
      const state = useAppStore.getState()
      const saveTargetFile =
        state.openFiles.find((openFile) => openFile.id === targetFile.id) ?? targetFile
      const draft = state.editorDrafts[saveTargetFile.id]
      const loaded = fileContents[activeFile.id]
      const cleanCodeContent =
        state.settings?.editorInsertFinalNewline === true &&
        activeFile.id === saveTargetFile.id &&
        isEditorWritableView(saveTargetFile) &&
        isCodeViewTab(state, saveTargetFile) &&
        loaded &&
        !loaded.isBinary &&
        !loaded.loadError &&
        !loaded.isStale
          ? loaded.content
          : undefined
      const needsCleanSave = cleanCodeContent !== undefined && needsFinalNewline(cleanCodeContent)
      if (
        draft === undefined &&
        !saveTargetFile.isUntitled &&
        !saveTargetFile.isDirty &&
        !needsCleanSave
      ) {
        return
      }
      // Why '' only for a frame view: the save queue collects its text. Any other tab with no text here must not be saved as an empty file.
      const noText = hasEditorFrameFlush(state, saveTargetFile.id) ? '' : undefined
      void handleSave(
        draft ??
          (activeFile.mode === 'markdown-preview' ? loaded?.content : cleanCodeContent) ??
          noText
      )
    }
    window.addEventListener(ORCA_EDITOR_REQUEST_CMD_SAVE_EVENT, handler)
    return () => window.removeEventListener(ORCA_EDITOR_REQUEST_CMD_SAVE_EVENT, handler)
  }, [activeFile, enabled, fileContents, handleSave, openFiles])
}
