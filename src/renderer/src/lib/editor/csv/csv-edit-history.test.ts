import { expect, it } from 'vitest'
import { recordCsvEdit, travelCsvEditHistory, type CsvEditHistory } from './csv-edit-history'
import {
  mutateCsvTextDocument,
  parseCsvTextDocument,
  type CsvTableMutation
} from './csv-text-document'

it('undoes and redoes table edits, but never over text changed elsewhere', () => {
  let text = 'item,price\napple,10\npear,20\nplum,30\n'
  let history: CsvEditHistory<string> | undefined
  const edit = (mutation: CsvTableMutation): void => {
    const next = mutateCsvTextDocument(parseCsvTextDocument(text, ','), mutation)
    history = recordCsvEdit(history, text, next, mutation.kind)
    text = next
  }
  const travel = (direction: 'undo' | 'redo'): string | undefined => {
    const result = travelCsvEditHistory(history, text, direction)
    if (result) {
      history = result.history
      text = result.history.text
    }
    return result?.view
  }

  edit({ kind: 'cells', edits: [{ row: 2, column: 1, value: '25' }] })
  edit({ kind: 'insert-column', at: 1, label: 'owner' })
  edit({ kind: 'delete-rows', rows: [1, 2] })
  expect(text).toBe('item,owner,price\nplum,,30\n')

  expect(travel('undo')).toBe('delete-rows')
  expect(text).toBe('item,owner,price\napple,,10\npear,,25\nplum,,30\n')
  expect(travel('undo')).toBe('insert-column')
  expect(text).toBe('item,price\napple,10\npear,25\nplum,30\n')
  expect(travel('undo')).toBe('cells')
  expect(text).toBe('item,price\napple,10\npear,20\nplum,30\n')
  expect(travel('undo')).toBeUndefined()

  travel('redo')
  travel('redo')
  expect(text).toBe('item,owner,price\napple,,10\npear,,25\nplum,,30\n')
  edit({ kind: 'delete-columns', columns: [1] })
  expect(text).toBe('item,price\napple,10\npear,25\nplum,30\n')
  expect(travel('redo')).toBeUndefined()

  text = 'item,price\napple,10\npear,25\nplum,31\n'
  expect(travel('undo')).toBeUndefined()
  edit({ kind: 'cells', edits: [{ row: 1, column: 0, value: 'fig' }] })
  expect(travel('undo')).toBe('cells')
  expect(travel('undo')).toBeUndefined()
  expect(text).toBe('item,price\napple,10\npear,25\nplum,31\n')
})
