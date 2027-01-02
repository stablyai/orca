import type { KeyboardEvent } from 'react'
import type { CsvCellSelection } from '../grid/csv-cell-selection'
import { editorShortcutMatches } from '../../commands/editor-shortcuts'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { keyTokenFromInput } from '#shared/keybindings/input-key-identities'
import { canReadCsvClipboardProgrammatically } from './clipboard/useCsvClipboard'

export function csvGridKeyDown(
  event: KeyboardEvent<HTMLDivElement>,
  {
    selection,
    columns,
    count,
    copy,
    paste,
    save,
    edit,
    clear,
    cancel,
    select,
    scrollToTop,
    selectAll
  }: {
    selection: CsvCellSelection | null
    columns: number
    count: number
    copy: () => Promise<void>
    paste: () => Promise<void>
    save: () => Promise<void>
    edit: (row: number, column: number) => void
    clear: () => void
    cancel: () => void
    select: (row: number, column: number, extend: boolean) => boolean
    scrollToTop: () => void
    selectAll: (selection: CsvCellSelection) => void
  }
): void {
  if (
    event.target !== event.currentTarget ||
    event.nativeEvent.isComposing ||
    event.defaultPrevented
  ) {
    return
  }
  if (editorShortcutMatches('editor.save', event)) {
    event.preventDefault()
    if (!event.repeat) {
      void save()
    }
    return
  }
  const platform = getShortcutPlatform()
  const modifier = platform === 'darwin' ? event.metaKey : event.ctrlKey
  const key = modifier && !event.altKey ? keyTokenFromInput(event, platform) : null
  if (key === 'C' || key === 'V' || key === 'A') {
    // Let the browser's native paste event deliver clipboardData when programmatic read is unavailable.
    if (key === 'V' && !canReadCsvClipboardProgrammatically()) {
      return
    }
    event.preventDefault()
    if (key === 'C') {
      void copy()
    }
    if (key === 'V') {
      void paste()
    }
    if (key === 'A' && columns) {
      selectAll({
        anchor: { row: 0, column: 0 },
        focus: { row: count, column: columns - 1 }
      })
    }
    return
  }
  const active = selection?.focus ?? { row: 0, column: 0 }
  if (event.key === 'Enter' || event.key === 'F2') {
    event.preventDefault()
    // Like the Edit cell button: the arrows may start from the header, but typing must not land there.
    if (selection) {
      edit(active.row, active.column)
    }
  } else if (event.key === 'Delete' || event.key === 'Backspace') {
    event.preventDefault()
    clear()
  } else if (event.key === 'Escape') {
    cancel()
  } else if (
    ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Tab'].includes(event.key)
  ) {
    let row = active.row
    let column = active.column
    if (event.key === 'ArrowUp') {
      row -= 1
    }
    if (event.key === 'ArrowDown') {
      row += 1
    }
    if (event.key === 'ArrowLeft') {
      column -= 1
    }
    if (event.key === 'ArrowRight') {
      column += 1
    }
    if (event.key === 'Home') {
      column = 0
      if (modifier) {
        row = 0
      }
    }
    if (event.key === 'End') {
      column = columns - 1
      if (modifier) {
        row = count
      }
    }
    if (event.key === 'Tab') {
      column += event.shiftKey ? -1 : 1
      if (column >= columns) {
        column = 0
        row += 1
      }
      if (column < 0) {
        column = columns - 1
        row -= 1
      }
      if (row < 0 || row > count) {
        return
      }
    }
    event.preventDefault()
    const selected = select(
      Math.max(0, Math.min(count, row)),
      Math.max(0, Math.min(columns - 1, column)),
      event.shiftKey && event.key !== 'Tab'
    )
    if (selected && modifier && event.key === 'Home') {
      scrollToTop()
    }
  }
}
