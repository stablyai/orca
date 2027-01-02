import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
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
  isOnlyCsvRecord,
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
import {
  cancelCsvCellEdit,
  isCsvSessionAlignedToDocument,
  pendingCsvCellEdit,
  useCsvPendingCell
} from './useCsvPendingCell'
import { useCsvEditHistory, type CsvColumnWidthChange } from './useCsvEditHistory'
import { useCsvTableSave } from './useCsvTableSave'
import type { CsvColumnWidths } from '@/lib/editor/csv/csv-column-width-preferences'
import type { EditorTabViewStateOwner } from '@/lib/editor/view-state/editor-view-state-cache'
import { CSV_PAGED_PREVIEW_BYTES } from '@/lib/editor/csv/csv-file-limits'
import { isUtf8ByteLengthWithinLimit } from '#shared/text/utf8-byte-limits'
import { CsvPreviewError } from '@/lib/editor/csv/csv-preview-error'
import { formatCsvPreviewError } from '../csv-preview-error-message'
import { useTranslate } from '../../../../i18n/use-translate'
import { useAppStore } from '@/store'

function createCsvCellEditSession(
  document: CsvTextDocument,
  row: number,
  column: number,
  sourceRow: number,
  isDirty: boolean | undefined
): CsvCellEditSession {
  const initialValue = document.rows[sourceRow]?.[column] ?? ''
  return {
    position: { row, column },
    sourceRow,
    source: document.source,
    baseValue: initialValue,
    originSource: document.source,
    wasDirty: Boolean(isDirty),
    value: initialValue
  }
}

/** The open cell in its record's new place after the text was replaced; null when that is not certain. */
function movedCsvCellEdit(
  draft: CsvCellEditSession,
  before: CsvTextDocument | null,
  after: { document: CsvTextDocument; inspectionRows: readonly number[] | null },
  isDirty: boolean
): CsvCellEditSession | null {
  const cell = { row: draft.sourceRow, column: draft.position.column }
  const moved = remapCsvInspectionSelection(
    { anchor: cell, focus: cell },
    { document: before, inspectionRows: null },
    after
  )
  if (!moved || !before) {
    return null
  }
  const { row, column } = moved.focus
  const sourceRow = csvSourceRow(row, after.inspectionRows)
  // A selection may stay on one of several equal rows; typed text must not land in the wrong one.
  if (!isOnlyCsvRecord(before, draft.sourceRow) || !isOnlyCsvRecord(after.document, sourceRow)) {
    return null
  }
  return {
    ...createCsvCellEditSession(after.document, row, column, sourceRow, isDirty),
    value: draft.value
  }
}

function selectedCsvSourceRows(
  selection: CsvCellSelection | null,
  inspectionRows: readonly number[] | null
): number[] {
  if (!selection) {
    return []
  }
  const bounds = csvSelectionBounds(selection)
  return Array.from({ length: bounds.lastRow - bounds.firstRow + 1 }, (_, index) =>
    csvSourceRow(bounds.firstRow + index, inspectionRows)
  )
}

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
  const clearAppSwitchRef = useRef<() => void>(() => {})
  const setCellEditing = (next: CsvCellEditSession | null): void => {
    editingRef.current = next
    if (next === null) {
      clearAppSwitchRef.current()
    }
    setEditing(next)
  }
  const openInput = useRef<HTMLTextAreaElement | null>(null)
  const attachInput = useCallback((node: HTMLTextAreaElement | null): void => {
    if (!node) {
      return
    }
    const moved = openInput.current
    openInput.current = node
    node.focus({ preventScroll: true })
    // A moved row draws a new input; typing must go on at the same place.
    if (moved) {
      node.setSelectionRange(moved.selectionStart, moved.selectionEnd, moved.selectionDirection)
    }
  }, [])
  const [error, setError] = useState<unknown>(null)
  const mounted = useRef(true)
  const current = useRef(document)
  const editedDocument = useRef(document)
  useLayoutEffect(() => {
    current.current = document
    if (!document) {
      return
    }
    const draft = editingRef.current
    if (!draft || isCsvSessionAlignedToDocument(draft, document.source)) {
      editedDocument.current = document
      return
    }
    // Typing alone marks the file dirty, so after a replacement only a stored draft still needs saving.
    const wasDirty = useAppStore.getState().editorDrafts[fileId ?? ''] !== undefined
    const moved = movedCsvCellEdit(
      draft,
      editedDocument.current,
      { document, inspectionRows },
      wasDirty
    )
    if (moved) {
      editedDocument.current = document
      // The grid brings the open cell into view only when the focus version changes after the cell moved.
      setSelected({ anchor: moved.position, focus: moved.position })
      setFocusVersion((version) => version + 1)
    }
    const next = moved ?? { ...draft, wasDirty }
    editingRef.current = next
    setEditing(next)
  }, [document, inspectionRows, fileId])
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
  const setSelectionSource = (locallyAppliedSource: string): void =>
    setSelectionView((previous) => ({ ...previous, locallyAppliedSource }))
  const fail = (reason: unknown): void => {
    if (mounted.current) {
      setError(reason)
    }
  }
  const clearError = (): void => {
    if (mounted.current) {
      setError(null)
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
    if (draft && !isCsvSessionAlignedToDocument(draft, document.source)) {
      fail(new CsvPreviewError('edit-conflict'))
      return null
    }
    try {
      const baseDocument =
        draft && draft.source !== document.source
          ? parseCsvTextDocument(draft.source, document.delimiter, document.filePath)
          : document
      const edit = pendingCsvCellEdit(baseDocument, draft)
      const cellMutation: CsvTableMutation = { kind: 'cells', edits: edit ? [edit] : [] }
      const typed = edit ? mutateCsvTextDocument(baseDocument, cellMutation) : baseDocument.source
      let source = typed
      if (mutation) {
        const next =
          typed === baseDocument.source
            ? baseDocument
            : parseCsvTextDocument(typed, baseDocument.delimiter, baseDocument.filePath)
        source = mutateCsvTextDocument(next, mutation)
      }
      const historyBefore = draft ? draft.originSource : document.source
      const cellRowChange: CsvRowChange =
        draft && historyBefore !== typed
          ? { kind: 'edit', rows: [draft.sourceRow] }
          : csvRowChange(cellMutation)
      if (source !== baseDocument.source) {
        setSelectionSource(source)
        onContentChange(source)
        const columnWidths = onStructureChange(mutation ?? cellMutation, source)
        history.record(historyBefore, typed, { rowChange: cellRowChange })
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
        if (historyBefore !== typed) {
          history.record(historyBefore, typed, { rowChange: cellRowChange })
        }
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
  const recordBoundedHistory = (before: string, after: string): void => {
    if (isUtf8ByteLengthWithinLimit(after, CSV_PAGED_PREVIEW_BYTES - 1)) {
      history.record(before, after)
    }
  }
  const { setRootRef, onAppSwitch, clearAppSwitch } = useCsvPendingCell({
    fileId,
    commit,
    document,
    currentSourceRef: current,
    editedDocumentRef: editedDocument,
    onContentChange,
    onPreserveContentChange:
      onContentChange &&
      ((source, originSource) => {
        recordBoundedHistory(originSource ?? document?.source ?? '', source)
        onContentChange(source)
      }),
    onStructureChange,
    onSelectionSource: setSelectionSource,
    onHistoryRecord: recordBoundedHistory,
    editingRef,
    onSessionChange: setCellEditing,
    fail,
    clearError
  })
  useLayoutEffect(() => {
    clearAppSwitchRef.current = clearAppSwitch
  }, [clearAppSwitch])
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
    editedDocument.current = document
    openInput.current = null
    setSelected(moveCsvSelection(null, row, column, false))
    setFocusVersion((previous) => previous + 1)
    setCellEditing(createCsvCellEditSession(document, row, column, sourceRow, isDirty))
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
        attachInput,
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
          cancelCsvCellEdit({
            previous,
            documentSource: document?.source,
            onContentChange,
            onRowsRestore,
            onSelectionSource: setSelectionSource,
            onDirtyStateHint
          })
          setError(null)
        },
        onAppSwitch,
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
  const selectedRows = (): number[] => selectedCsvSourceRows(selection, inspectionRows)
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
