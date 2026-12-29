import { expect, it } from 'vitest'
import type { GoogleApi, GoogleWrite } from './google-api-client'
import { upsertSheet } from './google-sheets'

const id = 'existing-keys-spreadsheet'

function spreadsheet(values: string[][], writes: GoogleWrite[]): GoogleApi {
  return {
    email: 'owner@example.test',
    find: async (_service, _url, read) =>
      read({
        spreadsheetId: id,
        properties: { title: 'Inventory' },
        sheets: [{ properties: { title: 'Stock' } }]
      }),
    get: async (_service, _url, read) => {
      const result = read({ range: `'Stock'!A1:B${values.length}`, values })
      if (result === null) {
        throw new Error('Invalid spreadsheet fixture')
      }
      return result
    },
    send: async (_service, write, read) => {
      writes.push(write)
      const result = read({ updates: { updatedRange: "'Stock'!A5:B5" } })
      if (result === null) {
        throw new Error('Invalid update fixture')
      }
      return result
    },
    bytes: async () => {
      throw new Error('Unexpected file download')
    }
  }
}

it('refuses ambiguous stored keys before changing any row while leaving unrelated duplicates alone', async () => {
  const stored = [
    ['SKU', 'Stock'],
    ['unique', '5'],
    ['item-42', '8'],
    [' item-42 ', '11']
  ]
  const writes: GoogleWrite[] = []
  await expect(
    upsertSheet(spreadsheet(stored, writes), {
      ref: id,
      key: 'SKU',
      values: [
        ['unique', 6],
        ['new', 1],
        ['item-42', 20]
      ]
    })
  ).rejects.toThrow('Existing key "item-42" matches rows 3, 4')
  expect(writes).toEqual([])

  const result = await upsertSheet(spreadsheet(stored, writes), {
    ref: id,
    key: 'SKU',
    values: [
      ['SKU', 'Stock'],
      ['unique', 6],
      ['new', 1]
    ]
  })
  expect(result.done).toBe('Updated 1, added 1')
  expect(writes.map((write) => write.json)).toEqual([
    {
      valueInputOption: 'USER_ENTERED',
      data: [{ range: "'Stock'!A2", values: [[null, 6]] }]
    },
    { majorDimension: 'ROWS', values: [['new', 1]] }
  ])
})

it('rejects a rounded integer key before writing any row and accepts the exact string ID', async () => {
  const stored = [
    ['SKU', 'Stock'],
    ['9007199254740992', '1'],
    ['9007199254740993', '2']
  ]
  const writes: GoogleWrite[] = []
  const api = spreadsheet(stored, writes)
  await expect(
    upsertSheet(api, {
      ref: id,
      key: 'SKU',
      values: [
        ['new', 4],
        [Number('9007199254740993'), 7]
      ]
    })
  ).rejects.toThrow('Quote large IDs')
  expect(writes).toEqual([])

  await upsertSheet(api, { ref: id, key: 'SKU', values: [['9007199254740993', 7]] })
  expect(writes.map((write) => write.json)).toEqual([
    {
      valueInputOption: 'USER_ENTERED',
      data: [{ range: "'Stock'!A3", values: [[null, 7]] }]
    }
  ])
})
