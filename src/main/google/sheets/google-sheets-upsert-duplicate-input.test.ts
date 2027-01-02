import { expect, it } from 'vitest'
import type { GoogleApi, GoogleWrite } from '../google-api-client'
import { upsertSheet, type Cell } from './google-sheets'

const id = 'sheets-upsert-input-fixture'
const header = ['Key', 'Value']

function sheetApi(writes: GoogleWrite[], existingRows?: Cell[][]): GoogleApi {
  return {
    email: 'owner@example.test',
    find: async (_service, _url, read) =>
      read({
        spreadsheetId: id,
        properties: { title: 'Records' },
        sheets: [{ properties: { title: 'Data' } }]
      }),
    get: async (_service, _url, read) => {
      const result = read({
        range: 'Data!A1:B3',
        values: existingRows ?? [header, ['stable', 'original'], ['old', 'original']]
      })
      if (result === null) {
        throw new Error('Invalid fixture')
      }
      return result
    },
    send: async (_service, write, read) => {
      writes.push(write)
      const result = read({ updates: { updatedRange: 'Data!A4:B5' } })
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

it('updates a record in row 1 of a sheet without a header when the key is a column letter', async () => {
  const writes: GoogleWrite[] = []
  const result = await upsertSheet(sheetApi(writes, [['INV-1', 'open']]), {
    ref: id,
    key: 'A',
    values: [['INV-1', 'paid']]
  })
  expect(result.done).toBe('Updated 1, added 0')
  expect(writes.map((write) => write.json)).toEqual([
    {
      valueInputOption: 'USER_ENTERED',
      data: [{ range: "'Data'!A1", values: [[null, 'paid']] }]
    }
  ])
})

it('prefers a later row over row 1 when both hold the key given by column letter', async () => {
  const writes: GoogleWrite[] = []
  const existingRows = [
    ['INV-1', 'open'],
    ['INV-1', 'paid']
  ]
  const result = await upsertSheet(sheetApi(writes, existingRows), {
    ref: id,
    key: 'A',
    values: [
      ['INV-1', 'x'],
      ['INV-2', 'y']
    ]
  })
  expect(result.done).toBe('Updated 1, added 1')
  expect(writes[0]?.json).toEqual({
    valueInputOption: 'USER_ENTERED',
    data: [{ range: "'Data'!A2", values: [[null, 'x']] }]
  })
})

it('never writes a record over the header passed with the data when the key is a column letter', async () => {
  const writes: GoogleWrite[] = []
  const result = await upsertSheet(
    sheetApi(writes, [
      ['ID', 'Status'],
      ['INV-1', 'open']
    ]),
    {
      ref: id,
      key: 'A',
      values: [
        ['ID', 'Status'],
        ['ID', 'paid']
      ]
    }
  )
  expect(result.done).toBe('Updated 0, added 1')
  expect(writes.map((write) => write.json)).toEqual([
    { majorDimension: 'ROWS', values: [['ID', 'paid']] }
  ])
})

it('adds a header passed with the data to an empty sheet when the key is a column letter', async () => {
  const writes: GoogleWrite[] = []
  const values = [header, ['INV-1', 'open']]
  const result = await upsertSheet(sheetApi(writes, []), { ref: id, key: 'A', values })
  expect(result.done).toBe('Updated 0, added 2')
  expect(writes.map((write) => write.json)).toEqual([{ majorDimension: 'ROWS', values }])
})

it('rejects repeated input keys before sending either updates or additions', async () => {
  for (const [first, second] of [
    ['new', ' new '],
    [1, ' 1 '],
    ['old', ' old '],
    ["'02134", '02134']
  ] satisfies [Cell, Cell][]) {
    const writes: GoogleWrite[] = []
    await expect(
      upsertSheet(sheetApi(writes), {
        ref: id,
        key: 'Key',
        values: [header, ['stable', 'changed'], [first, 'first'], [second, 'second']]
      })
    ).rejects.toThrow('Duplicate input key')
    expect(writes).toEqual([])
  }

  const writes: GoogleWrite[] = []
  const result = await upsertSheet(sheetApi(writes), {
    ref: id,
    key: 'Key',
    values: [header, ['stable', 'changed'], ['=new', '=value']]
  })
  expect(result.done).toBe('Updated 1, added 1')
  expect(new URL(writes[1]!.url).searchParams.get('valueInputOption')).toBe('RAW')
  expect(writes.map((write) => write.json)).toEqual([
    {
      valueInputOption: 'USER_ENTERED',
      data: [{ range: "'Data'!A2", values: [[null, 'changed']] }]
    },
    { majorDimension: 'ROWS', values: [['=new', '=value']] },
    {
      valueInputOption: 'USER_ENTERED',
      data: [{ range: "'Data'!A4", values: [[null, "'=value"]] }]
    }
  ])
})

it('matches existing rows when upsert input keys use a leading apostrophe text prefix', async () => {
  const writes: GoogleWrite[] = []
  const result = await upsertSheet(
    sheetApi(writes, [header, ['02134', 'old-zip'], ["'quoted", 'old-quoted']]),
    {
      ref: id,
      key: 'Key',
      values: [header, ["'02134", 'new-zip'], ["''quoted", 'new-quoted']]
    }
  )
  expect(result.done).toBe('Updated 2, added 0')
  expect(writes.map((write) => write.json)).toEqual([
    {
      valueInputOption: 'USER_ENTERED',
      data: [
        { range: "'Data'!A2", values: [[null, 'new-zip']] },
        { range: "'Data'!A3", values: [[null, 'new-quoted']] }
      ]
    }
  ])

  const bareWrites: GoogleWrite[] = []
  await expect(
    upsertSheet(sheetApi(bareWrites), {
      ref: id,
      key: 'Key',
      values: [header, ["'", 'empty-after-strip']]
    })
  ).rejects.toThrow('no value in the key column')
  expect(bareWrites).toEqual([])
})
