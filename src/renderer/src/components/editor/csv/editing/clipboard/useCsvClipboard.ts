import { useEffect, useLayoutEffect, useRef, type ClipboardEvent } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { APP_MENU_PASTE_EVENT } from '@/lib/clipboard/menu/app-menu-paste'
import { copyCsvSelection, pasteCsvSelection } from './csv-cell-clipboard'
import { shouldApplyCsvClipboardText } from './csv-clipboard-paste-guard'
import type { CsvCellSelection } from '../../grid/csv-cell-selection'
import type { CsvCellEditSession } from '../../grid/csv-grid-interaction'
import type { CsvCellEdit, CsvTextDocument } from '@/lib/editor/csv/csv-text-document'
import { CsvPreviewError } from '@/lib/editor/csv/csv-preview-error'
import { isSupersededClipboardWriteError } from '@/lib/clipboard/clipboard-write-failure'

/** Plain-HTTP paired web lacks navigator.clipboard.readText; reading returns '' and would clear cells. */
export function canReadCsvClipboardProgrammatically(): boolean {
  return (
    !isPairedWebClientWindow() ||
    (typeof navigator !== 'undefined' && typeof navigator.clipboard?.readText === 'function')
  )
}

export function useCsvClipboard({
  document,
  selection,
  editing,
  columns,
  inspectionRows,
  ownerId,
  apply,
  fail
}: {
  document: CsvTextDocument | null
  selection: CsvCellSelection | null
  editing: CsvCellEditSession | null
  columns: number
  inspectionRows: number[] | null
  ownerId: string
  apply: (edits: CsvCellEdit[]) => boolean
  fail: (reason: unknown) => void
}) {
  const mounted = useRef(true)
  const revision = useRef(0)
  useLayoutEffect(() => {
    revision.current += 1
  }, [
    document,
    inspectionRows,
    editing,
    selection?.anchor.row,
    selection?.anchor.column,
    selection?.focus.row,
    selection?.focus.column
  ])
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const pasteText = (text: string): void => {
    if (!document || !selection) {
      return
    }
    try {
      apply(pasteCsvSelection(text, selection, document.rows, columns, inspectionRows))
    } catch (reason) {
      fail(reason)
    }
  }
  const ownsFocus = (): boolean =>
    globalThis.document.activeElement?.getAttribute('data-csv-owner') === ownerId
  const paste = async (requireOwnerFocus = false): Promise<void> => {
    if (!document || !selection || !canReadCsvClipboardProgrammatically()) {
      return
    }
    const initialRevision = revision.current
    try {
      const { text, hasImage, filePaths } = await window.api.ui.readClipboardPasteContent({
        imageProbe: 'without-text'
      })
      const holdsOnlyImageOrFiles = text === '' && (hasImage === true || filePaths.length > 0)
      if (holdsOnlyImageOrFiles || !mounted.current || (requireOwnerFocus && !ownsFocus())) {
        return
      }
      if (initialRevision !== revision.current) {
        fail(new CsvPreviewError('paste-conflict'))
        return
      }
      pasteText(text)
    } catch (reason) {
      if (mounted.current) {
        fail(reason)
      }
    }
  }
  const copy = async (): Promise<void> => {
    if (!document || !selection) {
      return
    }
    try {
      await window.api.ui.writeClipboardText(
        copyCsvSelection(selection, document.rows, inspectionRows)
      )
    } catch (reason) {
      if (mounted.current && !isSupersededClipboardWriteError(reason)) {
        fail(reason)
      }
    }
  }
  const copyEvent = (event: ClipboardEvent<HTMLDivElement>): void => {
    if (!document || !selection || event.target !== event.currentTarget) {
      return
    }
    event.preventDefault()
    try {
      event.clipboardData.setData(
        'text/plain',
        copyCsvSelection(selection, document.rows, inspectionRows)
      )
    } catch (reason) {
      fail(reason)
    }
  }
  const pasteEvent = (event: ClipboardEvent<HTMLDivElement>): void => {
    if (event.target !== event.currentTarget) {
      return
    }
    event.preventDefault()
    const types = Array.from(event.clipboardData.types)
    const hasTextPlain = types.includes('text/plain')
    const text = hasTextPlain ? event.clipboardData.getData('text/plain') : ''
    // Image/file-only pastes often still list empty text/plain; applying it clears the selection.
    if (
      !shouldApplyCsvClipboardText({
        hasTextPlain,
        text,
        types,
        fileCount: event.clipboardData.files.length
      })
    ) {
      return
    }
    pasteText(text)
  }
  useEffect(() => {
    const handle = (event: Event): void => {
      if (document && selection && ownsFocus()) {
        event.preventDefault()
        void paste(true)
      }
    }
    window.addEventListener(APP_MENU_PASTE_EVENT, handle)
    return () => window.removeEventListener(APP_MENU_PASTE_EVENT, handle)
  })
  return { pasteText, paste, copy, copyEvent, pasteEvent }
}
