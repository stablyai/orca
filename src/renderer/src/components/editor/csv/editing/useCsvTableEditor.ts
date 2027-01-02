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
  csvFileHasDraft,
  followCsvDocument,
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
      openInput.current = null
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
  useLayoutEffect(() => {
    const previous = current.current
    current.current = document
    const draft = editingRef.current
    if (!draft || previous === document) {
      return
    }
    const followed = followCsvDocument(draft, previous, document, inspectionRows)
    if (followed !== draft) {
      setCellEditing({ ...followed, wasDirty: csvFileHasDraft(fileId) })
    }
  })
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
  const cancelCell = (): void => {
    const previous = editingRef.current
    setCellEditing(null)
    if (onContentChange) {
      cancelCsvCellEdit({
        previous,
        documentSource: document?.source,
        onContentChange,
        onRowsRestore,
        onSelectionSource: setSelectionSource,
        onDirtyStateHint
      })
    }
  }
  const update = (mutation?: CsvTableMutation): string | null => {
    if (!document || !onContentChange || current.current?.source !== document.source) {
      return null
    }
    if (editingRef.current && !isCsvSessionAlignedToDocument(editingRef.current, document.source)) {
      if (pendingCsvCellEdit(document, editingRef.current)) {
        fail(new CsvPreviewError('edit-conflict'))
        return null
      }
      cancelCell()
    }
    const draft = editingRef.current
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
          onDirtyStateHint?.(previous.wasDirty || pendingCsvCellEdit(document, next) !== null)
        },
        commit,
        save: () => {
          void save()
          return editingRef.current === null
        },
        cancel: () => {
          cancelCell()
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
              cancelCell()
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
