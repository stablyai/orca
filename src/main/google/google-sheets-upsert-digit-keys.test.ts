import { expect, it } from 'vitest'
import { z } from 'zod'
import type { GoogleApi } from './google-api-client'
import { upsertSheet, type Cell } from './google-sheets'

const Rows = z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])))
const WriteSchema = z.object({
  data: z.array(z.object({ range: z.string(), values: Rows })).optional(),
  values: Rows.optional()
})

/** A tab that stores cells as Sheets documents: typed numbers lose their spelling, `'` keeps text, null is skipped. */
function sheetApi(rows: string[][]): GoogleApi {
  const typed = (cell: Cell, stored = ''): string => {
    if (cell === null) {
      return stored
    }
    const text = String(cell)
    if (text.startsWith("'")) {
      return text.slice(1)
    }
    return /^[+-]?\d+(?:\.\d+)?(?:e\d+)?$/.test(text)
      ? String(Number(Number(text).toPrecision(15)))
      : text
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
        const at = Number(/\d+$/.exec(update.range)?.[0]) - 1
        rows[at] = update.values[0].map((cell, column) => typed(cell, rows[at][column]))
      }
      rows.push(...(values ?? []).map((row) => row.map((cell) => typed(cell))))
      return parsed(read({}))
    },
    bytes: async () => {
      throw new Error('Unexpected file download')
    }
  }
}

it.each(['007', '1234567890123456789', 1234567890123456, '1.10', '+15551234567', '12345e7'])(
  'updates one row on every run for the number-like key %s instead of adding duplicates',
  async (key) => {
    const rows = [['ID', 'Hours']]
    const api = sheetApi(rows)
    for (const hours of [1, 2, 3]) {
      await upsertSheet(api, { ref: 'digit-keys-spreadsheet', key: 'ID', values: [[key, hours]] })
    }
    expect(rows).toEqual([
      ['ID', 'Hours'],
      [String(key), '3']
    ])
  }
)
