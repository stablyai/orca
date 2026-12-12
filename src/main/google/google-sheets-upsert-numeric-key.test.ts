import { expect, it } from 'vitest'
import type { GoogleApi, GoogleWrite } from './google-api-client'
import { upsertSheet } from './google-sheets'

const id = 'sheets-upsert-numeric-key-fixture'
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
      const result = read({ range: 'Data!A1:B2', values: [header, ['stable', 'original']] })
      if (result === null) {
        throw new Error('Invalid fixture')
      }
      return result
    },
    send: async (_service, write, read) => {
      writes.push(write)
      const result = read({ updates: { updatedRange: 'Data!A3:B3' } })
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

it('writes a numeric-literal key as text so a repeat upsert matches on readback', async () => {
  const writes: GoogleWrite[] = []
  await upsertSheet(sheetApi(writes), {
    ref: id,
    key: 'Key',
    // -1e3 is a new key; 42 is a numeric value that must stay numeric.
    values: [header, ['-1e3', 42]]
  })
  // The key is text-prefixed; the numeric value is left alone.
  expect(writes.map((write) => write.json)).toEqual([
    { majorDimension: 'ROWS', values: [["'-1e3", 42]] }
  ])
})
