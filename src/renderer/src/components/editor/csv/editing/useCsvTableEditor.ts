import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { csvGridKeyDown } from './csv-grid-keyboard'
import type { CsvCellEditSession, CsvGridInteraction } from '../grid/csv-grid-interaction'
import {
  csvSelectionBounds,
  moveCsvSelection,
  remapCsvSelectionAfterColumnMove,
  type CsvCellSelection
} from '../grid/csv-cell-selection'
import { useCsvClipboard } from './clipboard/useCsvClipboard'
import {
  csvRowChange,
  csvSourceRow,
  remapCsvInspectionSelection,
  type CsvInspectionView,
  type CsvRowChange
} from './csv-inspection'
import {
  mutateCsvTextDocument,
  parseCsvTextDocument,
  type CsvTextDocument,
  type CsvTableMutation
} from '@/lib/editor/csv/csv-text-document'
import { pendingCsvCellEdit, useCsvPendingCell } from './useCsvPendingCell'
import { notePendingEditorInput } from '@/store/slices/editor/buffers/editor-pending-flush'
import { useCsvEditHistory, type CsvColumnWidthChange } from './useCsvEditHistory'
import { useCsvTableSave } from './useCsvTableSave'
import type { CsvColumnWidths } from '@/lib/editor/csv/csv-column-width-preferences'
import type { EditorTabViewStateOwner } from '@/lib/editor/view-state/editor-view-state-cache'
import { CSV_PAGED_PREVIEW_BYTES } from '@/lib/editor/csv/csv-file-limits'
import { isUtf8ByteLengthWithinLimit } from '#shared/text/utf8-byte-limits'
import { CsvPreviewError } from '@/lib/editor/csv/csv-preview-error'
import { formatCsvPreviewError } from '../csv-preview-error-message'
import { useTranslate } from '../../../../i18n/use-translate'

export function useCsvTableEditor({
  document,
  inspectionRows,
  onContentChange,
  onSave,
  onStructureChange,
  onRowsRestore,
  onColumnWidthsRestore,
  viewStateOwner,
  isDirty,
  onDirtyStateHint
}: {
  document: CsvTextDocument | null
  viewStateOwner?: EditorTabViewStateOwner
  isDirty?: boolean
  onDirtyStateHint?: (dirty: boolean) => void
  inspectionRows: number[] | null
  onContentChange?: (content: string) => void
  onSave?: (content: string) => Promise<boolean>
  onStructureChange: (
    mutation: CsvTableMutation,
    changedSource: string
  ) => CsvColumnWidthChange | undefined
  onRowsRestore: (change: CsvRowChange, restoredSource: string) => void
  onColumnWidthsRestore: (widths: CsvColumnWidths) => void
}) {
  const t = useTranslate()
  const ownerId = useId()
  const fileId = viewStateOwner?.fileId
  const [selected, setSelected] = useState<CsvCellSelection | null>(null)
  const [focusVersion, setFocusVersion] = useState(0)
  const [selectionView, setSelectionView] = useState<CsvInspectionView>({
    document,
    inspectionRows
  })
  if (selectionView.inspectionRows !== inspectionRows || selectionView.document !== document) {
    const view = { document, inspectionRows }
    setSelectionView(view)
    const next = remapCsvInspectionSelection(selected, selectionView, view)
    setSelected(next)
    if (next && (selectionView.restoredSelection || next.focus.row !== selected?.focus.row)) {
      setFocusVersion((version) => version + 1)
    }
  }
  const [editing, setEditing] = useState<CsvCellEditSession | null>(null)
  const editingRef = useRef<CsvCellEditSession | null>(null)
  const setCellEditing = (next: CsvCellEditSession | null): void => {
    editingRef.current = next
    setEditing(next)
    notePendingEditorInput()
  }
  const [error, setError] = useState<unknown>(null)
  const mounted = useRef(true)
  const current = useRef(document)
  useLayoutEffect(() => {
    current.current = document
  }, [document])
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const count = inspectionRows?.length ?? Math.max(0, (document?.rows.length ?? 0) - 1)
  const columns = document?.columnCount ?? 0
  const clamp = (position: { row: number; column: number }) => ({
    row: Math.min(position.row, count),
    column: Math.min(position.column, Math.max(0, columns - 1))
  })
  const selection =
    selected && columns ? { anchor: clamp(selected.anchor), focus: clamp(selected.focus) } : null
  const fail = (reason: unknown): void => {
    if (mounted.current) {
      setError(reason)
    }
  }
  const history = useCsvEditHistory({
    viewStateOwner,
    source: onContentChange && !editing ? document?.source : undefined,
    ownerId,
    selection,
    inspectionRows,
    onRowsRestore,
    onColumnWidthsRestore,
    apply: (source, restoredSelection) => {
      setSelectionView((previous) => ({
        ...previous,
        locallyAppliedSource: source,
        restoredSelection
      }))
      onContentChange?.(source)
      setError(null)
    }
  })
  const update = (mutation?: CsvTableMutation): string | null => {
    if (!document || !onContentChange || current.current?.source !== document.source) {
      return null
    }
    const draft = editingRef.current
    if (draft && draft.source !== document.source) {
      fail(new CsvPreviewError('edit-conflict'))
      return null
    }
    try {
      const edit = pendingCsvCellEdit(document, draft)
      const cellMutation: CsvTableMutation = { kind: 'cells', edits: edit ? [edit] : [] }
      const typed = edit ? mutateCsvTextDocument(document, cellMutation) : document.source
      let source = typed
      if (mutation) {
        const next =
          typed === document.source
            ? document
            : parseCsvTextDocument(typed, document.delimiter, document.filePath)
        source = mutateCsvTextDocument(next, mutation)
      }
      if (source !== document.source) {
        setSelectionView((previous) => ({ ...previous, locallyAppliedSource: source }))
        onContentChange(source)
        const columnWidths = onStructureChange(mutation ?? cellMutation, source)
        history.record(document.source, typed, { rowChange: csvRowChange(cellMutation) })
        history.record(typed, source, {
          rowChange: mutation && csvRowChange(mutation),
          columnWidths
        })
        if (mutation?.kind === 'move-column') {
          setSelected((previous) =>
            remapCsvSelectionAfterColumnMove(previous, mutation.from, mutation.to)
          )
        } else if (mutation && mutation.kind !== 'cells') {
          setSelected(null)
        }
      } else if (draft) {
        onDirtyStateHint?.(draft.wasDirty)
      }
      setCellEditing(null)
      setError(null)
      return source
    } catch (reason) {
      fail(reason)
      return null
    }
  }
  const apply = (mutation: CsvTableMutation): boolean => update(mutation) !== null
  const commit = (): boolean => update() !== null
  const setRootRef = useCsvPendingCell({
    fileId,
    commit,
    document,
    onContentChange:
      onContentChange &&
      ((source) => {
        if (isUtf8ByteLengthWithinLimit(source, CSV_PAGED_PREVIEW_BYTES - 1)) {
          history.record(document?.source ?? '', source)
        }
        onContentChange(source)
      }),
    editingRef,
    onSessionChange: setCellEditing
  })
  const select = (row: number, column: number, extend: boolean): boolean => {
    if (!commit()) {
      return false
    }
    setSelected((previous) => moveCsvSelection(previous, row, column, extend))
    setFocusVersion((previous) => previous + 1)
    return true
  }
  const edit = (row: number, column: number): void => {
    const position = editingRef.current?.position
    if (position?.row === row && position.column === column) {
      return
    }
    if (!document || !onContentChange || !commit()) {
      return
    }
    const sourceRow = csvSourceRow(row, inspectionRows)
    if (!document.rows[sourceRow]) {
      return
    }
    setSelected(moveCsvSelection(null, row, column, false))
    setFocusVersion((previous) => previous + 1)
    setCellEditing({
      position: { row, column },
      sourceRow,
      source: document.source,
      wasDirty: Boolean(isDirty),
      value: document.rows[sourceRow]?.[column] ?? ''
    })
  }
  const { pasteText, paste, copy, copyEvent, pasteEvent } = useCsvClipboard({
    document,
    selection,
    editing,
    columns,
    inspectionRows,
    ownerId,
    fail,
    apply: (edits) => apply({ kind: 'cells', edits })
  })
  const { saving, save } = useCsvTableSave({ onSave, commitSource: update, fail })
  const clear = (): void => {
    // The grid keeps focus until the edited cell scrolls in and mounts its input.
    if (!editingRef.current) {
      pasteText('')
    }
  }
  const interaction: CsvGridInteraction | undefined = onContentChange
    ? {
        selection,
        editing,
        focusVersion,
        ownerId,
        select,
        edit,
        change: (value) => {
          const previous = editingRef.current
          if (!previous) {
            return
          }
          const next = { ...previous, value }
          setCellEditing(next)
          const pending = pendingCsvCellEdit(document, next) !== null
          // Text typed after a reload still needs a save prompt, but must not mark newer edits clean.
          if (pending || previous.source === document?.source) {
            onDirtyStateHint?.(previous.wasDirty || pending)
          }
        },
        commit,
        save: () => {
          void save()
          return editingRef.current === null
        },
        cancel: () => {
          const previous = editingRef.current
          setCellEditing(null)
          if (previous?.source === document?.source) {
            onDirtyStateHint?.(previous?.wasDirty ?? false)
          }
          setError(null)
        },
        keyDown: (event, scrollToTop) =>
          csvGridKeyDown(event, {
            selection,
            columns,
            count,
            copy,
            paste,
            save,
            edit,
            clear,
            select,
            scrollToTop,
            cancel: () => {
              setSelected(null)
              setCellEditing(null)
            },
            selectAll: setSelected
          }),
        copy: copyEvent,
        paste: pasteEvent
      }
    : undefined
  const selectedRows = (): number[] => {
    if (!selection) {
      return []
    }
    const bounds = csvSelectionBounds(selection)
    return Array.from({ length: bounds.lastRow - bounds.firstRow + 1 }, (_, index) =>
      csvSourceRow(bounds.firstRow + index, inspectionRows)
    )
  }
  return {
    interaction,
    selection,
    error: error === null ? null : formatCsvPreviewError(error, t),
    saving,
    apply,
    save,
    copy,
    paste,
    edit,
    selectedRows,
    setRootRef,
    historyKeyDown: history.keyDown
  }
}
