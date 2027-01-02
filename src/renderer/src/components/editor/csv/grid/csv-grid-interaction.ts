import type { ClipboardEvent, KeyboardEvent } from 'react'
import type { CsvTextDocument } from '@/lib/editor/csv/csv-text-document'
import type { CsvCellPosition, CsvCellSelection } from './csv-cell-selection'

export type CsvCellEditSession = {
  position: CsvCellPosition
  value: string
  sourceRow: number
  /** The file as it was when the cell was opened. */
  opened: CsvTextDocument
  wasDirty: boolean
}

export type CsvGridInteraction = {
  selection: CsvCellSelection | null
  focusVersion: number
  ownerId: string
  editing: { position: CsvCellPosition; value: string } | null
  attachInput: (node: HTMLTextAreaElement | null) => void
  select: (row: number, column: number, extend: boolean) => boolean
  edit: (row: number, column: number) => void
  change: (value: string) => void
  commit: () => boolean
  cancel: () => void
  /** Whether the edited cell was taken over, so its input closes. */
  save: () => boolean
  keyDown: (event: KeyboardEvent<HTMLDivElement>, scrollToTop: () => void) => void
  copy: (event: ClipboardEvent<HTMLDivElement>) => void
  paste: (event: ClipboardEvent<HTMLDivElement>) => void
}
