import { expect, it } from 'vitest'
import { z } from 'zod'
import type { GoogleApi } from './google-api-client'
import { upsertSheet, type Cell } from './google-sheets'

const id = 'sheets-upsert-numeric-fixture'
const header = ['Amount', 'Key', 'Note']
const numericCells = new Map<string, number>([
  ['-1e3', -1000],
  ['-1000', -1000],
  ['+.5', 0.5],
  ['+2.', 2],
  ['-2.E-4', -0.0002],
  ['=1+1', 2]
])
const CellSchema = z.union([z.string(), z.number(), z.boolean(), z.null()])
const RowsSchema = z.array(z.array(CellSchema))

function storedCell(cell: Cell): Cell {
  if (typeof cell !== 'string') {
    return cell
  }
  return cell.startsWith("'") ? cell.slice(1) : (numericCells.get(cell) ?? cell)
}

function parsed<T>(read: (body: unknown) => T | null, body: unknown): T {
  const value = read(body)
  if (value === null) {
    throw new Error('Invalid fixture response')
  }
  return value
}

function sheetApi(): { api: GoogleApi; rows: Cell[][] } {
  const rows: Cell[][] = [header]
  const api: GoogleApi = {
    email: 'owner@example.test',
    find: async (_service, _url, read) =>
      read({
        spreadsheetId: id,
        properties: { title: 'Records' },
        sheets: [{ properties: { title: 'Data' } }]
      }),
    get: async (_service, _url, read) =>
      parsed(read, {
        range: `Data!C5:E${rows.length + 4}`,
        values: rows.map((row) => row.map((cell) => String(cell ?? '')))
      }),
    send: async (_service, write, read) => {
      if (write.url.endsWith('/values:batchUpdate')) {
        const body = z
          .object({
            valueInputOption: z.literal('USER_ENTERED'),
            data: z.array(z.object({ range: z.string(), values: RowsSchema }))
          })
          .parse(write.json)
        for (const update of body.data) {
          const row = /^'Data'!C(\d+)$/.exec(update.range)?.[1]
          if (!row) {
            throw new Error('Update missed the table origin')
          }
          rows.splice(
            Number(row) - 5,
            update.values.length,
            ...update.values.map((line) => line.map(storedCell))
          )
        }
        return parsed(read, {})
      }
      const url = new URL(write.url)
      if (
        !url.pathname.endsWith(':append') ||
        url.searchParams.get('valueInputOption') !== 'USER_ENTERED'
      ) {
        throw new Error('Unexpected write')
      }
      const body = z.object({ values: RowsSchema }).parse(write.json)
      rows.push(...body.values.map((row) => row.map(storedCell)))
      return parsed(read, { updates: { updatedRange: `Data!C6:E${rows.length + 4}` } })
    },
    bytes: async () => {
      throw new Error('Unexpected download')
    }
  }
  return { api, rows }
}

it('updates literal numeric keys on repeated upserts without merging equivalent spellings', async () => {
  const { api, rows } = sheetApi()
  const first = await upsertSheet(api, {
    ref: id,
    key: 'D',
    values: [
      header,
      ['+.5', '-1e3', 'old'],
      ['+.5', '-1000', 'old'],
      ['+.5', '+.5', 'old'],
      ['+.5', '+2.', 'old'],
      ['+.5', 'stable', 'old'],
      ['+.5', 7, 'old']
    ]
  })
  expect(first.done).toBe('Updated 0, added 6')
  const second = await upsertSheet(api, {
    ref: id,
    key: 'D',
    values: [
      header,
      ['-2.E-4', '-1e3', 'new'],
      ['-2.E-4', '-1000', 'new'],
      ['-2.E-4', '+.5', 'new'],
      ['-2.E-4', '+2.', 'new'],
      ['-2.E-4', 'stable', 'new'],
      ['-2.E-4', 7, 'new']
    ]
  })
  expect(second.done).toBe('Updated 6, added 0')
  expect(rows).toEqual([
    header,
    [-0.0002, '-1e3', 'new'],
    [-0.0002, '-1000', 'new'],
    [-0.0002, '+.5', 'new'],
    [-0.0002, '+2.', 'new'],
    [-0.0002, 'stable', 'new'],
    [-0.0002, 7, 'new']
  ])
})

it('keeps numeric key identity with formulas enabled while still evaluating formula cells', async () => {
  const { api, rows } = sheetApi()
  await upsertSheet(api, {
    ref: id,
    key: 'Key',
    formulas: true,
    values: [
      ['=1+1', '-1e3', 'old'],
      ['=1+1', '=1+1', 'formula key']
    ]
  })
  const second = await upsertSheet(api, {
    ref: id,
    key: 'Key',
    formulas: true,
    values: [['=1+1', '-1e3', 'new']]
  })
  expect(second.done).toBe('Updated 1, added 0')
  expect(rows).toEqual([header, [2, '-1e3', 'new'], [2, 2, 'formula key']])
})
