import { expect, it } from 'vitest'
import { z } from 'zod'
import type { GoogleApi } from './google-api-client'
import { upsertSheet, type Cell } from './google-sheets'

const Rows = z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])))
const WriteSchema = z.object({
  data: z.array(z.object({ range: z.string(), values: Rows })).optional(),
  values: Rows.optional()
})

/**
 * A tab that stores cells as Sheets documents: RAW is kept as sent, typed numbers lose their spelling,
 * `'` keeps text, null is skipped. Plain text cells keep all they get, the undocumented worst case for `'`.
 * An append inserts its rows right after the first table, above everything below the first blank row.
 */
function sheetApi(rows: string[][], plainText: boolean): GoogleApi {
  const typed = (cell: Cell, stored = ''): string => {
    if (cell === null) {
      return stored
    }
    const text = String(cell)
    if (plainText) {
      return text
    }
    if (text.startsWith("'")) {
      return text.slice(1)
    }
    if (/^[+-]?\d+e[+-]?\d+$/.test(text)) {
      return Number(text).toExponential(2).toUpperCase()
    }
    return /^[+-]?\d+(?:\.\d+)?$/.test(text) ? String(Number(Number(text).toPrecision(15))) : text
  }
  const parsed = <T>(value: T | null): T => {
    if (value === null) {
      throw new Error('Invalid spreadsheet fixture')
    }
    return value
  }
  return {
    email: 'owner@example.test',
    find: async (_service, _url, read) =>
      read({
        spreadsheetId: 'digit-keys-spreadsheet',
        properties: { title: 'Staff' },
        sheets: [{ properties: { title: 'People' } }]
      }),
    get: async (_service, _url, read) =>
      parsed(read({ range: `People!A1:B${rows.length}`, values: rows })),
    send: async (_service, write, read) => {
      const { data, values } = WriteSchema.parse(write.json)
      for (const update of data ?? []) {
        const start = Number(/\d+$/.exec(update.range)?.[0]) - 1
        for (const [index, row] of update.values.entries()) {
          const at = start + index
          rows[at] = row.map((cell, column) => typed(cell, rows[at][column]))
        }
      }
      const raw = new URL(write.url).searchParams.get('valueInputOption') === 'RAW'
      const blank = rows.findIndex((row) => row.length === 0)
      const end = blank === -1 ? rows.length : blank
      const updatedRange = `People!A${end + 1}`
      rows.splice(
        end,
        0,
        ...(values ?? []).map((row) => row.map((cell) => (raw ? String(cell) : typed(cell))))
      )
      return parsed(read({ updates: { updatedRange } }))
    },
    bytes: async () => {
      throw new Error('Unexpected file download')
    }
  }
}

it('rejects a rounded new ID before writing the batch and accepts its exact string', async () => {
  const rows = [
    ['ID', 'Hours'],
    ['old', '1']
  ]
  const api = sheetApi(rows, false)
  const args = { ref: 'digit-keys-spreadsheet', key: 'ID' }
  const values: Cell[][] = [
    ['old', 2],
    [Number('9007199254740993'), 7]
  ]
  await expect(upsertSheet(api, { ...args, values })).rejects.toThrow(/quoted string/)
  await upsertSheet(api, { ...args, values: [['9007199254740993', 7]] })
  expect(rows).toEqual([
    ['ID', 'Hours'],
    ['old', '1'],
    ['9007199254740993', '7']
  ])
})

it.each([
  '007',
  '1234567890123456789',
  1234567890123456,
  '1.10',
  '+15551234567',
  '12345e7',
  '-1e-7'
])(
  'updates one row on every run for the number-like key %s instead of adding duplicates',
  async (key) => {
    for (const plainText of [false, true]) {
      const rows = [['ID', 'Hours'], ['old', '0'], [], ['below', '0']]
      const api = sheetApi(rows, plainText)
      for (const hours of [1, 2, 3]) {
        await upsertSheet(api, {
          ref: 'digit-keys-spreadsheet',
          key: 'ID',
          values: [
            ['7', hours],
            [key, hours],
            ['old', hours],
            ['below', hours]
          ]
        })
        const stored = String(hours)
        expect(rows).toEqual([
          ['ID', 'Hours'],
          ['old', stored],
          ['7', stored],
          [String(key), stored],
          [],
          ['below', stored]
        ])
      }
    }
  }
)
