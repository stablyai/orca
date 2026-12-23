import { expect, it } from 'vitest'
import type { GoogleApi, GoogleWrite } from './google-api-client'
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

it('refuses a key naming two columns unless one header matches it exactly', async () => {
  const rows = [
    ['alpha', 'x'],
    ['beta', 'y']
  ]
  const values = [['alpha', 'y']]
  for (const { columns, key } of [
    { columns: ['SKU', 'SKU'], key: 'SKU' },
    { columns: ['SKU', 'sku'], key: 'Sku' }
  ]) {
    const writes: GoogleWrite[] = []
    await expect(
      upsertSheet(sheetApi(writes, [columns, ...rows]), { ref: id, key, values })
    ).rejects.toThrow(`Multiple columns match "${key}" (A, B)`)
    expect(writes).toEqual([])
  }

  for (const { key, range } of [
    { key: 'SKU', range: "'Data'!A2" },
    { key: 'sku', range: "'Data'!A3" }
  ]) {
    const writes: GoogleWrite[] = []
    await upsertSheet(sheetApi(writes, [['SKU', 'sku'], ...rows]), { ref: id, key, values })
    expect(writes.map((write) => write.json)).toEqual([
      { valueInputOption: 'USER_ENTERED', data: [{ range, values }] }
    ])
  }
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
  expect(writes.map((write) => write.json)).toEqual([
    {
      valueInputOption: 'USER_ENTERED',
      data: [{ range: "'Data'!A2", values: [['stable', 'changed']] }]
    },
    { majorDimension: 'ROWS', values: [["'=new", "'=value"]] }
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
        { range: "'Data'!A2", values: [["'02134", 'new-zip']] },
        { range: "'Data'!A3", values: [["''quoted", 'new-quoted']] }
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
