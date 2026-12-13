import { expect, it } from 'vitest'
import type { GoogleApi, GoogleWrite } from './google-api-client'
import { upsertSheet, type Cell } from './google-sheets'

const id = 'sheets-upsert-numeric-key-fixture'
const header = ['Key', 'Value']

function sheetApi(writes: GoogleWrite[], rows: Cell[][], urls?: string[]): GoogleApi {
  return {
    email: 'owner@example.test',
    find: async (_service, _url, read) =>
      read({
        spreadsheetId: id,
        properties: { title: 'Records' },
        sheets: [{ properties: { title: 'Data' } }]
      }),
    get: async (_service, url, read) => {
      urls?.push(String(url))
      const result = read({
        range: `Data!A1:B${rows.length + 1}`,
        values: [header, ...rows]
      })
      if (result === null) {
        throw new Error('Invalid fixture')
      }
      return result
    },
    send: async (_service, write, read) => {
      writes.push(write)
      const result = read({ updates: { updatedRange: 'Data!A9:B9' } })
      if (result === null) {
        throw new Error('Invalid write response')
      }
      return result
    },
    bytes: async () => {
      throw new Error('Unexpected download')
    }
  }
}

it('updates a row whose stored key is the number an input literal reads back as', async () => {
  // The sheet holds the number -1000; -1e3 is the same number, so the row is updated, not appended.
  const writes: GoogleWrite[] = []
  await upsertSheet(sheetApi(writes, [[-1000, 'original']]), {
    ref: id,
    key: 'Key',
    values: [header, ['-1e3', 42]]
  })
  expect(writes.map((write) => write.json)).toEqual([
    { valueInputOption: 'USER_ENTERED', data: [{ range: "'Data'!A2", values: [['-1e3', 42]] }] }
  ])
})

it('matches a leading-dot literal against the number it stores', async () => {
  const writes: GoogleWrite[] = []
  await upsertSheet(sheetApi(writes, [[0.5, 'original']]), {
    ref: id,
    key: 'Key',
    values: [header, ['+.5', 'changed']]
  })
  expect(writes.map((write) => write.json)).toEqual([
    {
      valueInputOption: 'USER_ENTERED',
      data: [{ range: "'Data'!A2", values: [['+.5', 'changed']] }]
    }
  ])
})

it('does not match a numeric input against a text cell that spells a similar value', async () => {
  // "1.1" stored as text stays text; "1.10" reads back as the number 1.1, so they are different keys.
  const writes: GoogleWrite[] = []
  await upsertSheet(sheetApi(writes, [['1.1', 'original']]), {
    ref: id,
    key: 'Key',
    values: [header, ['1.10', 'added']]
  })
  expect(writes.map((write) => write.json)).toEqual([
    { majorDimension: 'ROWS', values: [['1.10', 'added']] }
  ])
})

it('rejects two input keys that read back as the same number', async () => {
  const writes: GoogleWrite[] = []
  await expect(
    upsertSheet(sheetApi(writes, []), {
      ref: id,
      key: 'Key',
      values: [header, ['1', 'first'], ['+1', 'second']]
    })
  ).rejects.toThrow('Duplicate input key')
  expect(writes).toEqual([])
})

it('reads the key column unformatted and dates as their formatted string', async () => {
  const urls: string[] = []
  await upsertSheet(sheetApi([], [['12/13/2026', 'original']], urls), {
    ref: id,
    key: 'Key',
    values: [header, ['12/13/2026', 'changed']]
  })
  const url = new URL(urls[0]!)
  expect(url.searchParams.get('valueRenderOption')).toBe('UNFORMATTED_VALUE')
  expect(url.searchParams.get('dateTimeRenderOption')).toBe('FORMATTED_STRING')
})

it('refuses two input keys that would update the same existing row', async () => {
  const writes: GoogleWrite[] = []
  await expect(
    upsertSheet(sheetApi(writes, [[1, 'original']]), {
      ref: id,
      key: 'Key',
      values: [header, ['1.0', 'by number'], ["'1", 'by text']]
    })
  ).rejects.toThrow('match the same existing row')
  expect(writes).toEqual([])
})
