import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { registerPendingEditorFlush } from '@/store/slices/editor/buffers/editor-pending-flush'
import { ORCA_EDITOR_FILE_SAVED_EVENT } from '@/lib/editor/autosave/editor-autosave'
import { isEditorSavedEventFor } from '../../save/commands/editor-saved-event-view'
import type { CsvCellEdit, CsvTextDocument } from '@/lib/editor/csv/csv-text-document'
import { editCsvTextCells } from '@/lib/editor/csv/csv-text-cell-edits'
import type { CsvCellEditSession } from '../grid/csv-grid-interaction'

export function pendingCsvCellEdit(
  document: CsvTextDocument | null,
  draft: CsvCellEditSession | null
): CsvCellEdit | null {
  if (!draft) {
    return null
  }
  const { sourceRow: row, value } = draft
  const { column } = draft.position
  // A short row shows blank cells without storing the extra separators.
  return value === (document?.rows[row]?.[column] ?? '') ? null : { row, column, value }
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
  onContentChange?: (content: string) => void
  editingRef: RefObject<CsvCellEditSession | null>
  onSessionChange: (session: CsvCellEditSession) => void
}) {
  const latest = useRef({ commit, document, onContentChange, onSessionChange })
  // The document the open cell was typed in: another pane or a reload can replace it meanwhile.
  const cellDocument = useRef<CsvTextDocument | null>(null)
  useLayoutEffect(() => {
    latest.current = { commit, document, onContentChange, onSessionChange }
    if (document && editingRef.current?.source === document.source) {
      cellDocument.current = document
    }
  })
  const pendingText = useRef<PendingCellText | null>(null)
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
      () => preservePendingCell(editingRef, latest.current),
      () => {
        const draft = editingRef.current
        const current = latest.current.document
        const isBehind = draft !== null && draft.source !== current?.source
        const document = isBehind ? cellDocument.current : current
        if (!draft || !document || !isPendingCellChanged(draft, document)) {
          pendingText.current = null
          return undefined
        }
        if (pendingText.current?.draft !== draft || pendingText.current.document !== document) {
          pendingText.current = { draft, document, text: textWithPendingCell(draft, document) }
        }
        return { text: pendingText.current.text, isBehind }
      }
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
      if (draft && draft.source === detail.content) {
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
        preservePendingCell(editingRef, latest.current)
      }
    },
    [editingRef]
  )
}

type PendingCellText = { draft: CsvCellEditSession; document: CsvTextDocument; text: string }

const isPendingCellChanged = (draft: CsvCellEditSession, document: CsvTextDocument): boolean =>
  draft.source === document.source &&
  draft.value !== (document.rows[draft.sourceRow]?.[draft.position.column] ?? '')

const textWithPendingCell = (draft: CsvCellEditSession, document: CsvTextDocument): string =>
  editCsvTextCells(
    document,
    [{ row: draft.sourceRow, column: draft.position.column, value: draft.value }],
    true
  )

/** Preserve active cell text as a draft even when normal commit refuses preview limits. */
function preservePendingCell(
  editingRef: RefObject<CsvCellEditSession | null>,
  snapshot: { document: CsvTextDocument | null; onContentChange?: (content: string) => void }
): void {
  const draft = editingRef.current
  if (!draft || !snapshot.document || draft.source !== snapshot.document.source) {
    return
  }
  const edit = pendingCsvCellEdit(snapshot.document, draft)
  if (edit) {
    snapshot.onContentChange?.(editCsvTextCells(snapshot.document, [edit], true))
  }
  editingRef.current = null
}
