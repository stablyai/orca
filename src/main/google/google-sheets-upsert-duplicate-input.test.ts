import { expect, it } from 'vitest'
import type { GoogleApi, GoogleWrite } from './google-api-client'
import { upsertSheet, type Cell } from './google-sheets'

const id = 'sheets-upsert-input-fixture'
const header = ['Key', 'Value']

function sheetApi(writes: GoogleWrite[]): GoogleApi {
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
        values: [header, ['stable', 'original'], ['old', 'original']]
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

it('rejects repeated input keys before sending either updates or additions', async () => {
  for (const [first, second] of [
    ['new', ' new '],
    [1, ' 1 '],
    ['old', ' old ']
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
