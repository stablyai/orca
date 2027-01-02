import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { registerPendingEditorFlush } from '@/store/slices/editor/buffers/editor-pending-flush'
import { ORCA_EDITOR_FILE_SAVED_EVENT } from '@/lib/editor/autosave/editor-autosave'
import { isEditorSavedEventFor } from '../../save/commands/editor-saved-event-view'
import type { CsvCellEdit, CsvTextDocument } from '@/lib/editor/csv/csv-text-document'
import { editCsvTextCells } from '@/lib/editor/csv/csv-text-cell-edits'
import type { CsvCellEditSession } from '../grid/csv-grid-interaction'
import { csvRowOfOpenCell } from './csv-inspection'
import { useAppStore } from '@/store'
import { firstOpenFileById } from '@/store/slices/editor/tabs/workspace-editor-files'
import { getDiskBaselineSignature } from '#shared/file-write/disk-baseline-signature'
import {
  editorModelDraftHolder,
  setEditorDiskBaseline
} from '../../save/queue/editor-save-disk-precondition'
import { setModelExternalMutation } from '../../save/queue/editor-save-rebaseline'

type ChangeContent = (content: string, previous: string) => void

/** The typed text as an edit of `document`; row -1 when its cell is not certain there. */
export function pendingCsvCellEdit(
  document: CsvTextDocument | null,
  draft: CsvCellEditSession | null
): CsvCellEdit | null {
  if (!draft) {
    return null
  }
  const { sourceRow, opened, value } = draft
  const { column } = draft.position
  // A short row shows blank cells without storing the extra separators.
  if (value === (opened.rows[sourceRow]?.[column] ?? '')) {
    return null
  }
  const row = document ? csvRowOfOpenCell(opened, document, sourceRow, column) : -1
  return { row, column, value }
}

export function useCsvPendingCell({
  fileId,
  commit,
  document,
  onContentChange,
  editingRef,
  onSessionChange
}: {
  fileId?: string
  commit: () => boolean
  document: CsvTextDocument | null
  onContentChange?: ChangeContent
  editingRef: RefObject<CsvCellEditSession | null>
  onSessionChange: (session: CsvCellEditSession | null) => void
}) {
  const latest = useRef({ commit, document, onContentChange, onSessionChange })
  useLayoutEffect(() => {
    latest.current = { commit, document, onContentChange, onSessionChange }
  })
  useEffect(() => {
    if (!fileId) {
      return
    }
    const unregister = registerPendingEditorFlush(
      fileId,
      () => {
        if (!latest.current.commit()) {
          throw new Error('Resolve the pending CSV cell edit before saving.')
        }
      },
      () => pendingCsvCellEdit(latest.current.document, editingRef.current) !== null,
      () => preservePendingCell(fileId, editingRef.current, latest.current)
    )
    const saved = (event: Event): void => {
      if (!(event instanceof CustomEvent)) {
        return
      }
      const detail: unknown = event.detail
      if (
        typeof detail !== 'object' ||
        detail === null ||
        !isEditorSavedEventFor(detail, fileId) ||
        !('content' in detail)
      ) {
        return
      }
      const draft = editingRef.current
      if (draft && draft.opened.source === detail.content) {
        latest.current.onSessionChange({ ...draft, wasDirty: false })
      }
    }
    window.addEventListener(ORCA_EDITOR_FILE_SAVED_EVENT, saved)
    return () => {
      unregister()
      window.removeEventListener(ORCA_EDITOR_FILE_SAVED_EVENT, saved)
    }
  }, [fileId, editingRef])
  return useCallback(
    (node: HTMLDivElement | null): void => {
      if (!node) {
        preservePendingCell(fileId, editingRef.current, latest.current)
      }
    },
    [fileId, editingRef]
  )
}

/** Preserve active cell text as a draft even when normal commit refuses it. */
function preservePendingCell(
  fileId: string | undefined,
  draft: CsvCellEditSession | null,
  {
    document,
    onContentChange,
    onSessionChange
  }: {
    document: CsvTextDocument | null
    onContentChange?: ChangeContent
    onSessionChange: (session: null) => void
  }
): void {
  if (!draft) {
    return
  }
  const edit = pendingCsvCellEdit(document, draft)
  if (edit && document && edit.row >= 0) {
    onContentChange?.(editCsvTextCells(document, [edit], true), document.source)
  } else if (edit && fileId && onContentChange) {
    // Another view's unsaved edits must not be replaced.
    if (csvFileHasDraft(fileId)) {
      return
    }
    keepEditOfChangedFile(fileId, draft, { ...edit, row: draft.sourceRow }, onContentChange)
  }
  onSessionChange(null)
}

export function csvFileHasDraft(fileId: string | undefined): boolean {
  const state = useAppStore.getState()
  const file = fileId === undefined ? undefined : firstOpenFileById(state.openFiles, fileId)
  return file !== undefined && editorModelDraftHolder(state, file) !== undefined
}

/** Without a certain cell in the new version, the tab keeps the version that was typed in, as a
 *  conflict with the file on disk. */
function keepEditOfChangedFile(
  fileId: string,
  { opened }: CsvCellEditSession,
  edit: CsvCellEdit,
  onContentChange: ChangeContent
): void {
  onContentChange(editCsvTextCells(opened, [edit], true), opened.source)
  // No draft means that the file now holds this very text.
  if (csvFileHasDraft(fileId)) {
    const state = useAppStore.getState()
    setEditorDiskBaseline(state, fileId, getDiskBaselineSignature(opened.source))
    setModelExternalMutation(state, fileId, 'changed')
  }
}
