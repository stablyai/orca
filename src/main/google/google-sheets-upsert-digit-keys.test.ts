import { expect, it } from 'vitest'
import { z } from 'zod'
import type { GoogleApi, GoogleWrite } from './google-api-client'
import { upsertSheet, type Cell } from './google-sheets'
import { newKeyNeedsText } from './google-sheets-upsert-keys'

const Rows = z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])))
const WriteSchema = z.object({
  valueInputOption: z.enum(['USER_ENTERED', 'RAW']).optional(),
  data: z.array(z.object({ range: z.string(), values: Rows })).optional(),
  values: Rows.optional()
})

/**
 * A tab that stores cells as Sheets documents: RAW is kept as sent, typed numbers lose their spelling
 * (including 16+ digit integers and scientific notation), `'` keeps text, null is skipped. Plain text
 * cells keep all they get, the undocumented worst case for `'`.
 * An append inserts its rows right after the first table, above everything below the first blank row.
 */
function sheetApi(rows: string[][], plainText: boolean, writes?: GoogleWrite[]): GoogleApi {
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
    if (/^\d{2}\/\d{2}\/\d{4}$/.test(text)) {
      const [month, day, year] = text.split('/')
      return `${Number(month)}/${Number(day)}/${year}`
    }
    if (/^[+-]?\d{16,}$/.test(text) || /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)e[+-]?\d+$/i.test(text)) {
      return Number(text).toExponential(2).toUpperCase()
    }
    return /^[+-]?\d+(?:\.\d+)?$/.test(text) ? String(Number(Number(text).toPrecision(15))) : text
  }
  const rawCell = (cell: Cell, stored = ''): string => (cell === null ? stored : String(cell))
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
      parsed(read({ range: `People!A1:C${rows.length}`, values: rows })),
    send: async (_service, write, read) => {
      writes?.push(write)
      const { valueInputOption, data, values } = WriteSchema.parse(write.json)
      const batchRaw = valueInputOption === 'RAW'
      for (const update of data ?? []) {
        const start = Number(/\d+$/.exec(update.range)?.[0]) - 1
        for (const [index, row] of update.values.entries()) {
          const at = start + index
          rows[at] = row.map((cell, column) =>
            batchRaw ? rawCell(cell, rows[at][column]) : typed(cell, rows[at][column])
          )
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

it.each<[Cell, string]>([
  ['007', '007'],
  ['1234567890123456789', '1234567890123456789'],
  [1234567890123456, '1234567890123456'],
  ['-1000000000000000', '-1000000000000000'],
  [-1000000000000000, '-1000000000000000'],
  ['-1234567890123456789', '-1234567890123456789'],
  ['+1000000000000000', '+1000000000000000'],
  ['1.10', '1.10'],
  ['+15551234567', '+15551234567'],
  ['12345e7', '12345e7'],
  ['1e-7', '1e-7'],
  ['-1e-7', '-1e-7'],
  ['1e+21', '1e+21'],
  ["'02134", '02134'],
  ["''quoted", "'quoted"],
  ["'note", 'note']
])(
  'updates one row on every run for the text-sensitive key %s instead of adding duplicates',
  async (key, storedKey) => {
    for (const plainText of [false, true]) {
      const rows = [
        ['ID', 'Hours', 'Date'],
        ['old', '0', '5/1/2026'],
        [],
        ['below', '0', '5/1/2026']
      ]
      const api = sheetApi(rows, plainText)
      const expectedDate = plainText ? '05/01/2026' : '5/1/2026'
      for (const hours of [1, 2, 3]) {
        await upsertSheet(api, {
          ref: 'digit-keys-spreadsheet',
          key: 'ID',
          values: [
            ['7', hours, '05/01/2026'],
            [key, hours, '05/01/2026'],
            ['old', hours, '05/01/2026'],
            ['below', hours, '05/01/2026']
          ]
        })
        const stored = String(hours)
        expect(rows).toEqual([
          ['ID', 'Hours', 'Date'],
          ['old', stored, expectedDate],
          ['7', stored, expectedDate],
          [storedKey, stored, expectedDate],
          [],
          ['below', stored, expectedDate]
        ])
      }
    }
  }
)

it('does not keep unsafe JS numbers as text so distinct large numeric IDs cannot overwrite each other', async () => {
  const rows = [['ID', 'Note']]
  const api = sheetApi(rows, false)
  // Two distinct integer IDs that round to the same IEEE-754 double in JSON.
  await upsertSheet(api, {
    ref: 'digit-keys-spreadsheet',
    key: 'ID',
    values: [[Number('1234567890123456789'), 'first']]
  })
  await upsertSheet(api, {
    ref: 'digit-keys-spreadsheet',
    key: 'ID',
    values: [[Number('1234567890123456800'), 'second']]
  })
  expect(rows).toHaveLength(3)
  expect(rows[1][1]).toBe('first')
  expect(rows[2][1]).toBe('second')
})

it('leaves unsafe numbers, dates, booleans, formatted values, and ordinary keys on USER_ENTERED', async () => {
  for (const key of [
    Number('1234567890123456789'),
    Number('-1234567890123456789'),
    1e-7,
    1e21,
    '2026-01-05',
    'TRUE',
    true,
    false,
    '10%',
    '$10.00',
    '1,234.50',
    'SKU-123',
    '7',
    7,
    '-42',
    -42,
    '3.14',
    3.14,
    '=new',
    "'"
  ]) {
    expect(newKeyNeedsText(key), `expected ${JSON.stringify(key)} to not need RAW text`).toBe(false)
  }

  const rows = [['ID', 'Hours', 'Date']]
  const writes: GoogleWrite[] = []
  await upsertSheet(sheetApi(rows, false, writes), {
    ref: 'digit-keys-spreadsheet',
    key: 'ID',
    values: [['2026-01-05', 1, '05/01/2026']]
  })
  expect(writes).toHaveLength(1)
  expect(new URL(writes[0].url).searchParams.get('valueInputOption')).toBe('USER_ENTERED')
})
