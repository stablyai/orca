// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { parseCsvTextDocument } from '@/lib/editor/csv/csv-text-document'
import { pendingEditorTexts } from '@/store/slices/editor/buffers/editor-pending-flush'
import type { CsvCellEditSession } from '../grid/csv-grid-interaction'
import { useCsvPendingCell } from './useCsvPendingCell'

vi.mock('@/store', () => ({ useAppStore: { getState: () => ({ openFiles: [] }) } }))

afterEach(cleanup)

const parse = (source: string) => parseCsvTextDocument(source, ',', '/w/a.csv')

/** A cell open on the first value of `source`, with `value` typed into it. */
const session = (source: string, value: string): CsvCellEditSession => ({
  position: { row: 0, column: 0 },
  value,
  sourceRow: 1,
  source,
  baseValue: 'a',
  originSource: source,
  wasDirty: false
})

function openCell(draft: CsvCellEditSession) {
  const editingRef = { current: draft }
  const hook = renderHook(
    ({ source }) =>
      useCsvPendingCell({
        fileId: 'file',
        commit: () => true,
        document: parse(source),
        currentSourceRef: { current: parse(source) },
        onStructureChange: () => {},
        onSelectionSource: () => {},
        editingRef,
        onSessionChange: () => {},
        fail: () => {},
        clearError: () => {}
      }),
    { initialProps: { source: draft.source } }
  )
  return { editingRef, show: (source: string) => hook.rerender({ source }) }
}

it('hands over the file with the typed cell in it', () => {
  openCell(session('h\na\n', 'typed'))
  expect(pendingEditorTexts('file')).toEqual([{ text: 'h\ntyped\n', isBehind: false }])
})

it('holds nothing while the cell is unchanged', () => {
  openCell(session('h\na\n', 'a'))
  expect(pendingEditorTexts('file')).toEqual([])
})

it('builds on the text the cell was typed in once another replaced it', () => {
  const cell = openCell(session('h\na\n', 'typed'))
  cell.show('h\nother\n')
  expect(pendingEditorTexts('file')).toEqual([{ text: 'h\ntyped\n', isBehind: true }])
})

it('builds on a staged text the document does not show yet', () => {
  const cell = openCell(session('h\na\n', 'typed'))
  cell.editingRef.current = {
    ...session('h\ntyped\n', 'typed on'),
    baseValue: 'typed',
    originSource: 'h\na\n',
    stagedFromSource: 'h\na\n'
  }
  expect(pendingEditorTexts('file')).toEqual([{ text: 'h\ntyped on\n', isBehind: false }])
})
