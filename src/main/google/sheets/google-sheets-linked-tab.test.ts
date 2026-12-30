import { expect, it } from 'vitest'
import type { GoogleApi } from '../google-api-client'
import { writeSheet } from './google-sheets'

it('never writes to the first tab in place of the tab named by a link', async () => {
  const id = 'quarterly-sheet-fixture'
  const writes: string[] = []
  const unexpected = () => Promise.reject(new Error('Unexpected read'))
  const api: GoogleApi = {
    email: 'owner@example.test',
    get: unexpected,
    bytes: unexpected,
    find: async (_service, url, read) => {
      const includesId = /\bsheetId\b/.test(new URL(url).searchParams.get('fields') ?? '')
      return read({
        spreadsheetId: id,
        properties: { title: 'Quarterly reports' },
        sheets: [
          { properties: { ...(includesId && { sheetId: 0 }), title: 'Archive' } },
          { properties: { ...(includesId && { sheetId: 42 }), title: 'Current' } }
        ]
      })
    },
    send: async (_service, write, read) => {
      const range = decodeURIComponent(new URL(write.url).pathname.split('/').at(-1) ?? '')
      writes.push(range)
      const result = read({ updatedRange: range })
      if (result === null) {
        throw new Error('Invalid write response')
      }
      return result
    }
  }
  const write = (gid: number, tab?: string) =>
    writeSheet(api, {
      ref: `https://docs.google.com/spreadsheets/d/${id}/edit#gid=${gid}`,
      tab,
      range: 'B2',
      values: [['approved']]
    })
  await write(42)
  await write(42, 'Archive')
  await expect(write(17)).rejects.toThrow('tab')
  expect(writes).toEqual(["'Current'!B2", "'Archive'!B2"])
})
