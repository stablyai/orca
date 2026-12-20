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
import { csvSourceRow, remapCsvInspectionSelection } from './csv-inspection'
import {
  mutateCsvTextDocument,
  parseCsvTextDocument,
  type CsvTextDocument,
  type CsvTableMutation
} from '../document/csv-text-document'
import { useCsvPendingCell } from './useCsvPendingCell'
import { CsvPreviewError } from '../csv-preview-error'
import { formatCsvPreviewError } from '../csv-preview-error-message'
import { useTranslate } from '../../../../i18n/use-translate'
import { runWithFinally } from '@/lib/run-with-finally'

export function useCsvTableEditor({
  document,
  inspectionRows,
  onContentChange,
  onSave,
  onStructureChange,
  fileId,
  isDirty,
  onDirtyStateHint
}: {
  document: CsvTextDocument | null
  fileId?: string
  isDirty?: boolean
  onDirtyStateHint?: (dirty: boolean) => void
  inspectionRows: number[] | null
  onContentChange?: (content: string) => void
  onSave?: (content: string) => Promise<boolean>
  onStructureChange: (mutation: CsvTableMutation) => void
}) {
  const t = useTranslate()
  const ownerId = useId()
  const [selected, setSelected] = useState<CsvCellSelection | null>(null)
  const [focusVersion, setFocusVersion] = useState(0)
  const [committed, setCommitted] = useState<ReadonlySet<string>>(() => new Set())
  const [selectionView, setSelectionView] = useState({ document, inspectionRows })
  if (selectionView.inspectionRows !== inspectionRows || selectionView.document !== document) {
    const view = { document, inspectionRows }
    setSelectionView(view)
    const next = remapCsvInspectionSelection(selected, selectionView, view, committed)
    setSelected(next)
    if (next && next.focus.row !== selected?.focus.row) {
      setFocusVersion((version) => version + 1)
    }
  }
  const [editing, setEditing] = useState<CsvCellEditSession | null>(null)
  const editingRef = useRef<CsvCellEditSession | null>(null)
  const setCellEditing = (next: CsvCellEditSession | null): void => {
    editingRef.current = next
    setEditing(next)
  }
  const [error, setError] = useState<unknown>(null)
  const [saving, setSaving] = useState(false)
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
      const cellMutation: CsvTableMutation = {
        kind: 'cells',
        edits: draft
          ? [{ row: draft.sourceRow, column: draft.position.column, value: draft.value }]
          : []
      }
      let source = draft ? mutateCsvTextDocument(document, cellMutation) : document.source
      if (mutation) {
        const next =
          source === document.source ? document : parseCsvTextDocument(source, document.delimiter)
        source = mutateCsvTextDocument(next, mutation)
      }
      if (source !== document.source) {
        // The trail resets from the newest source: a replacement a later commit retired can
        // never be committed again, so the set stays bounded.
        setCommitted(new Set([source]))
        onContentChange(source)
        onStructureChange(mutation ?? cellMutation)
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
    onContentChange,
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
    if (!document || !onContentChange || !commit()) {
      return
    }
    const sourceRow = csvSourceRow(row, inspectionRows)
    if (!document.rows[sourceRow]) {
      return
    }
    setSelected(moveCsvSelection(null, row, column, false))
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
  const save = async (): Promise<void> => {
    if (!onSave || saving) {
      return
    }
    const source = update()
    if (source === null) {
      return
    }
    setSaving(true)
    await runWithFinally(
      async () => {
        try {
          if (!(await onSave(source))) {
            fail(new CsvPreviewError('save-failed'))
          }
        } catch (reason) {
          fail(reason)
        }
      },
      () => {
        if (mounted.current) {
          setSaving(false)
        }
      }
    )
  }
  const clear = (): void => pasteText('')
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
          setCellEditing({ ...previous, value })
          onDirtyStateHint?.(
            previous.wasDirty ||
              value !== document?.rows[previous.sourceRow]?.[previous.position.column]
          )
        },
        commit,
        save: () => void save(),
        cancel: () => {
          const previous = editingRef.current
          setCellEditing(null)
          if (previous?.source === document?.source) {
            onDirtyStateHint?.(previous?.wasDirty ?? false)
          }
          setError(null)
        },
        keyDown: (event) =>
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
    setRootRef
  }
}
