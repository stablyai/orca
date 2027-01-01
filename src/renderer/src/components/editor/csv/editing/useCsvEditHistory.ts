import { useEffect, type KeyboardEvent } from 'react'
import { APP_MENU_SELECTION_ACTION_EVENT } from '@/lib/app-commands/app-menu-selection-actions'
import type { CsvColumnWidths } from '@/lib/editor/csv/csv-column-width-preferences'
import {
  recordCsvEdit,
  travelCsvEditHistory,
  type CsvEditHistory,
  type CsvHistoryDirection
} from '@/lib/editor/csv/csv-edit-history'
import {
  type EditorTabViewStateOwner,
  EditorViewStateCache,
  setWithLRU
} from '@/lib/editor/view-state/editor-view-state-cache'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { useAppStore } from '@/store'
import { editorBufferIdentityOf } from '@/store/slices/editor/buffers/editor-buffer-identity'
import { firstOpenFileById } from '@/store/slices/editor/tabs/workspace-editor-files'
import { keybindingMatchesInput } from '#shared/keybindings/matching'
import { moveCsvSelection, type CsvCellSelection } from '../grid/csv-cell-selection'
import { csvSourceRow, undoneCsvRowChange, type CsvRowChange } from './csv-inspection'

export type CsvColumnWidthChange = Record<CsvHistoryDirection, CsvColumnWidths>
type CsvEditEffects = { rowChange?: CsvRowChange; columnWidths?: CsvColumnWidthChange }
type CsvEditView = CsvEditEffects & {
  /** Rows are file rows: a sort or filter can change before the step is undone. */
  selection: CsvCellSelection | null
}

const csvEditHistoryCache = new EditorViewStateCache<CsvEditHistory<CsvEditView>>()
const MAX_CLOSED_FILE_HISTORIES = 4

/** Table edits bypass the source editor and its history. The cache outlives tab switches. */
export function useCsvEditHistory({
  viewStateOwner,
  source,
  ownerId,
  selection,
  inspectionRows,
  onRowsRestore,
  onColumnWidthsRestore,
  apply
}: {
  viewStateOwner?: EditorTabViewStateOwner
  /** Undefined while the table cannot be changed. */
  source: string | undefined
  ownerId: string
  selection: CsvCellSelection | null
  inspectionRows: readonly number[] | null
  onRowsRestore: (change: CsvRowChange, restoredSource: string) => void
  onColumnWidthsRestore: (widths: CsvColumnWidths) => void
  apply: (source: string, restoredSelection: CsvCellSelection | null) => void
}) {
  const store = (historyKey: string, history: CsvEditHistory<CsvEditView>): void =>
    setWithLRU(csvEditHistoryCache, historyKey, history, MAX_CLOSED_FILE_HISTORIES, viewStateOwner)
  const record = (before: string, after: string, effects?: CsvEditEffects): void => {
    const historyKey = csvHistoryKey(viewStateOwner)
    if (historyKey === null) {
      return
    }
    const history = recordCsvEdit(csvEditHistoryCache.get(historyKey), before, after, {
      selection:
        selection && inspectionRows
          ? focusCell(selection, csvSourceRow(selection.focus.row, inspectionRows))
          : selection,
      ...effects
    })
    if (history) {
      store(historyKey, history)
    }
  }
  const travel = (direction: CsvHistoryDirection): void => {
    const historyKey = csvHistoryKey(viewStateOwner)
    const result =
      source === undefined || historyKey === null
        ? null
        : travelCsvEditHistory(csvEditHistoryCache.get(historyKey), source, direction)
    if (!result || historyKey === null) {
      return
    }
    store(historyKey, result.history)
    const restoredSource = result.history.text
    const { selection: edited, rowChange, columnWidths } = result.view
    apply(
      restoredSource,
      edited && direction === 'redo' ? focusCell(edited, edited.focus.row) : edited
    )
    if (rowChange) {
      onRowsRestore(
        direction === 'undo' ? undoneCsvRowChange(rowChange) : rowChange,
        restoredSource
      )
    }
    if (columnWidths) {
      onColumnWidthsRestore(columnWidths[direction])
    }
  }
  const keyDown = (event: KeyboardEvent<HTMLElement>): void => {
    const direction = csvHistoryShortcut(event)
    if (!direction || event.defaultPrevented || !ownsHistoryTarget(event.target, ownerId)) {
      return
    }
    // Even with nothing left: Chromium would undo typing in the filter field instead.
    event.preventDefault()
    travel(direction)
  }
  useEffect(() => {
    const onMenuAction = (event: Event): void => {
      const action: unknown = event instanceof CustomEvent ? event.detail : undefined
      if (
        (action === 'undo' || action === 'redo') &&
        ownsHistoryTarget(globalThis.document.activeElement, ownerId)
      ) {
        event.preventDefault()
        travel(action)
      }
    }
    window.addEventListener(APP_MENU_SELECTION_ACTION_EVENT, onMenuAction)
    return () => window.removeEventListener(APP_MENU_SELECTION_ACTION_EVENT, onMenuAction)
  })
  return { record, keyDown }
}

/** Files on different hosts can share an id (a bare path); an unknown host keeps to its own tab. */
function csvHistoryKey(owner: EditorTabViewStateOwner | undefined): string | null {
  const state = useAppStore.getState()
  const file = owner && firstOpenFileById(state.openFiles, owner.fileId)
  return file
    ? JSON.stringify([editorBufferIdentityOf(file, state)?.key ?? { tab: owner.tabId }, file.id])
    : null
}

function focusCell(selection: CsvCellSelection, row: number): CsvCellSelection {
  return moveCsvSelection(null, row, selection.focus.column, false)
}

/** Text fields keep their own undo, and menus render outside the table's element. */
function ownsHistoryTarget(target: EventTarget | null, ownerId: string): boolean {
  return (
    target instanceof Element &&
    !isEditableTarget(target) &&
    target.closest('[data-csv-editor]')?.getAttribute('data-csv-editor') === ownerId
  )
}

function csvHistoryShortcut(event: KeyboardEvent<HTMLElement>): CsvHistoryDirection | null {
  const platform = getShortcutPlatform()
  const matches = (binding: string): boolean => keybindingMatchesInput(binding, event, platform)
  if (matches('Mod+Z')) {
    return 'undo'
  }
  return matches('Mod+Shift+Z') || (platform !== 'darwin' && matches('Ctrl+Y')) ? 'redo' : null
}
