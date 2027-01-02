import type { ClipboardEvent, KeyboardEvent } from 'react'
import type { CsvTextDocument } from '@/lib/editor/csv/csv-text-document'
import type { CsvCellPosition, CsvCellSelection } from './csv-cell-selection'

export type CsvCellEditSession = {
  position: CsvCellPosition
  value: string
  sourceRow: number
  source: string
  baseValue: string
  originSource: string
  /** Previous `document.source` while React has not yet committed a staged edit. */
  stagedFromSource?: string
  /** `source`, parsed, while the file holds a version in which this cell has no certain place. */
  detachedDocument?: CsvTextDocument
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
  onAppSwitch: () => () => void
  /** Whether the edited cell was taken over, so its input closes. */
  save: () => boolean
  keyDown: (event: KeyboardEvent<HTMLDivElement>, scrollToTop: () => void) => void
  copy: (event: ClipboardEvent<HTMLDivElement>) => void
  paste: (event: ClipboardEvent<HTMLDivElement>) => void
}
