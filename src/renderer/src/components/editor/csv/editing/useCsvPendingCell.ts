import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import {
  notifyPendingEditorAutosaveChange,
  registerPendingEditorFlush
} from '@/store/slices/editor/buffers/editor-pending-flush'
import { ORCA_EDITOR_FILE_SAVED_EVENT } from '@/lib/editor/autosave/editor-autosave'
import { isEditorSavedEventFor } from '../../save/commands/editor-saved-event-view'
import {
  mutateCsvTextDocument,
  parseCsvTextDocument,
  type CsvCellEdit,
  type CsvTableMutation,
  type CsvTextDocument
} from '@/lib/editor/csv/csv-text-document'
import { editCsvTextCells } from '@/lib/editor/csv/csv-text-cell-edits'
import { CsvPreviewError } from '@/lib/editor/csv/csv-preview-error'
import { useAppStore } from '@/store'
import { firstOpenFileById } from '@/store/slices/editor/tabs/workspace-editor-files'
import type { CsvCellEditSession } from '../grid/csv-grid-interaction'
import type { CsvRowChange } from './csv-inspection'

export function isCsvSessionAlignedToDocument(
  draft: CsvCellEditSession,
  documentSource: string | undefined
): boolean {
  return (
    documentSource !== undefined &&
    (draft.source === documentSource || draft.stagedFromSource === documentSource)
  )
}

export function pendingCsvCellEdit(
  document: CsvTextDocument | null,
  draft: CsvCellEditSession | null
): CsvCellEdit | null {
  if (!draft) {
    return null
  }
  const { sourceRow: row, value } = draft
  const { column } = draft.position
  // While a staged source awaits React's re-render, `draft.baseValue` already reflects `draft.source`.
  const currentValue =
    document && document.source === draft.source
      ? (document.rows[row]?.[column] ?? '')
      : draft.source === draft.originSource
        ? (document?.rows[row]?.[column] ?? '')
        : draft.baseValue
  // A short row shows blank cells without storing the extra separators.
  return value === currentValue ? null : { row, column, value }
}

export function cancelCsvCellEdit({
  previous,
  documentSource,
  onContentChange,
  onRowsRestore,
  onSelectionSource,
  onDirtyStateHint
}: {
  previous: CsvCellEditSession | null
  documentSource: string | undefined
  onContentChange: (content: string) => void
  onRowsRestore: (change: CsvRowChange, restoredSource: string) => void
  onSelectionSource: (source: string) => void
  onDirtyStateHint?: (dirty: boolean) => void
}): void {
  if (!previous) {
    return
  }
  if (!isCsvSessionAlignedToDocument(previous, documentSource)) {
    if (!previous.wasDirty) {
      onDirtyStateHint?.(false)
    }
    return
  }
  if (previous.originSource !== previous.source) {
    onSelectionSource(previous.originSource)
    onContentChange(previous.originSource)
    onRowsRestore({ kind: 'edit', rows: [previous.sourceRow] }, previous.originSource)
  } else {
    onDirtyStateHint?.(previous.wasDirty)
  }
}

/** Publish the open cell's typed text to drafts without closing the editor or recording history yet. */
export function stageCsvCellEdit({
  document,
  currentSource,
  draft,
  onContentChange,
  onStructureChange,
  onSelectionSource,
  onSessionChange,
  isFileDirty,
  fail,
  clearError
}: {
  document: CsvTextDocument | null
  currentSource: string | undefined
  draft: CsvCellEditSession | null
  onContentChange?: (content: string) => void
  onStructureChange: (mutation: CsvTableMutation, changedSource: string) => unknown
  onSelectionSource: (source: string) => void
  onSessionChange: (session: CsvCellEditSession) => void
  isFileDirty: () => boolean
  fail: (reason: unknown) => void
  clearError: () => void
}): 'staged' | 'skipped' | 'failed' {
  if (!document || !onContentChange || currentSource !== document.source) {
    return 'skipped'
  }
  if (!draft) {
    return 'skipped'
  }
  if (!isCsvSessionAlignedToDocument(draft, document.source)) {
    if (pendingCsvCellEdit(document, draft) === null) {
      return 'skipped'
    }
    fail(new CsvPreviewError('edit-conflict'))
    return 'failed'
  }
  if (draft.source !== document.source) {
    return 'skipped'
  }
  const edit = pendingCsvCellEdit(document, draft)
  if (!edit) {
    return 'skipped'
  }
  try {
    const cellMutation: CsvTableMutation = { kind: 'cells', edits: [edit] }
    const source = mutateCsvTextDocument(document, cellMutation)
    if (source === document.source) {
      return 'skipped'
    }
    const nextSession: CsvCellEditSession = {
      ...draft,
      source,
      stagedFromSource: document.source,
      baseValue: draft.value,
      wasDirty: true
    }
    onSelectionSource(source)
    // Advance session before onContentChange so the synchronous autosave scan does not re-arm for the same cell.
    onSessionChange(nextSession)
    onContentChange(source)
    onStructureChange(cellMutation, source)
    if (!isFileDirty()) {
      onSessionChange({ ...nextSession, wasDirty: false })
    }
    clearError()
    return 'staged'
  } catch (reason) {
    fail(reason)
    return 'failed'
  }
}

export function useCsvPendingCell({
  fileId,
  commit,
  document,
  currentSourceRef,
  onContentChange,
  onPreserveContentChange,
  onStructureChange,
  onSelectionSource,
  onHistoryRecord,
  editingRef,
  onSessionChange,
  fail,
  clearError
}: {
  fileId?: string
  commit: () => boolean
  document: CsvTextDocument | null
  currentSourceRef: RefObject<CsvTextDocument | null>
  onContentChange?: (content: string) => void
  onPreserveContentChange?: (content: string, originSource?: string) => void
  onStructureChange: (mutation: CsvTableMutation, changedSource: string) => unknown
  onSelectionSource: (source: string) => void
  onHistoryRecord?: (before: string, after: string) => void
  editingRef: RefObject<CsvCellEditSession | null>
  onSessionChange: (session: CsvCellEditSession) => void
  fail: (reason: unknown) => void
  clearError: () => void
}) {
  const appSwitchedRef = useRef(false)
  const retryAutosaveRef = useRef(false)
  const clearAppSwitch = useCallback((): void => {
    retryAutosaveRef.current = false
    if (appSwitchedRef.current) {
      appSwitchedRef.current = false
      notifyPendingEditorAutosaveChange()
    }
  }, [])
  const onAppSwitch = useCallback((): (() => void) => {
    appSwitchedRef.current = true
    notifyPendingEditorAutosaveChange()
    return clearAppSwitch
  }, [clearAppSwitch])
  // Another pane or a reload can leave no readable document under the open cell.
  const lastDocument = useRef<CsvTextDocument | null>(null)
  const latest = useRef({
    commit,
    document,
    onContentChange,
    onPreserveContentChange,
    onStructureChange,
    onSelectionSource,
    onHistoryRecord,
    onSessionChange,
    fail,
    clearError
  })
  useLayoutEffect(() => {
    latest.current = {
      commit,
      document,
      onContentChange,
      onPreserveContentChange,
      onStructureChange,
      onSelectionSource,
      onHistoryRecord,
      onSessionChange,
      fail,
      clearError
    }
    // Once React commits the staged document, drop the pre-stage bridge so later external reloads are not masked.
    const draft = editingRef.current
    if (draft && draft.stagedFromSource !== undefined && document?.source === draft.source) {
      editingRef.current = { ...draft, stagedFromSource: undefined }
    }
    if (
      retryAutosaveRef.current &&
      appSwitchedRef.current &&
      document &&
      currentSourceRef.current?.source === document.source
    ) {
      retryAutosaveRef.current = false
      notifyPendingEditorAutosaveChange()
    }
    lastDocument.current = document ?? lastDocument.current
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
      {
        flush: () => {
          if (!appSwitchedRef.current) {
            return
          }
          const outcome = stageCsvCellEdit({
            document: latest.current.document,
            currentSource: currentSourceRef.current?.source,
            draft: editingRef.current,
            onContentChange: latest.current.onContentChange,
            onStructureChange: latest.current.onStructureChange,
            onSelectionSource: latest.current.onSelectionSource,
            onSessionChange: latest.current.onSessionChange,
            isFileDirty: () =>
              Boolean(firstOpenFileById(useAppStore.getState().openFiles, fileId)?.isDirty),
            fail: latest.current.fail,
            clearError: latest.current.clearError
          })
          if (outcome === 'failed') {
            retryAutosaveRef.current = false
            appSwitchedRef.current = false
          } else if (
            outcome === 'skipped' &&
            currentSourceRef.current?.source !== latest.current.document?.source &&
            pendingCsvCellEdit(latest.current.document, editingRef.current) !== null
          ) {
            retryAutosaveRef.current = true
          }
        },
        hasChange: () =>
          appSwitchedRef.current &&
          pendingCsvCellEdit(latest.current.document, editingRef.current) !== null
      },
      () => {
        const draft = editingRef.current
        const current = latest.current.document
        const shape = current ?? lastDocument.current
        if (!draft || !shape) {
          pendingText.current = null
          return undefined
        }
        if (pendingText.current?.draft !== draft || pendingText.current.document !== current) {
          pendingText.current = {
            draft,
            document: current,
            text: textWithPendingCell(draft, current, shape)
          }
        }
        const { text } = pendingText.current
        const isBehind = !isCsvSessionAlignedToDocument(draft, current?.source)
        return text === undefined ? undefined : { text, isBehind }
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
  }, [fileId, editingRef, currentSourceRef])
  const setRootRef = useCallback(
    (node: HTMLDivElement | null): void => {
      if (!node) {
        preservePendingCell(editingRef, latest.current)
      }
    },
    [editingRef]
  )
  return { setRootRef, onAppSwitch, clearAppSwitch }
}

type PendingCellText = {
  draft: CsvCellEditSession
  document: CsvTextDocument | null
  text: string | undefined
}

/** The open cell's text put into what it was typed on, which is not always the document shown. */
function textWithPendingCell(
  draft: CsvCellEditSession,
  current: CsvTextDocument | null,
  shape: CsvTextDocument
): string | undefined {
  const base =
    current?.source === draft.source
      ? current
      : parseCsvTextDocument(draft.source, shape.delimiter, shape.filePath)
  const edit = pendingCsvCellEdit(base, draft)
  return edit ? editCsvTextCells(base, [edit], true) : undefined
}

/** Preserve active cell text as a draft even when normal commit refuses preview limits. */
function preservePendingCell(
  editingRef: RefObject<CsvCellEditSession | null>,
  snapshot: {
    document: CsvTextDocument | null
    onPreserveContentChange?: (content: string, originSource?: string) => void
    onHistoryRecord?: (before: string, after: string) => void
  }
): void {
  const draft = editingRef.current
  if (
    !draft ||
    !snapshot.document ||
    !isCsvSessionAlignedToDocument(draft, snapshot.document.source)
  ) {
    return
  }
  const baseDocument =
    draft.source !== snapshot.document.source
      ? parseCsvTextDocument(draft.source, snapshot.document.delimiter, snapshot.document.filePath)
      : snapshot.document
  const edit = pendingCsvCellEdit(baseDocument, draft)
  if (edit) {
    snapshot.onPreserveContentChange?.(
      editCsvTextCells(baseDocument, [edit], true),
      draft.originSource
    )
  } else if (draft.originSource !== draft.source) {
    snapshot.onHistoryRecord?.(draft.originSource, draft.source)
  }
  editingRef.current = null
}
