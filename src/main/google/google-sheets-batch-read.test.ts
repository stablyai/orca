import { expect, it } from 'vitest'
import type { GoogleApi } from './google-api-client'
import { readDrive } from './google-drive-read'

const ID = 'spreadsheet123456789012345'

it('reads every spreadsheet tab through bounded URLs while preserving order and empty tabs', async () => {
  const titles = Array.from({ length: 100 }, (_, index) => `${'销售明细'.repeat(6)} '${index}'`)
  const quoted = titles.map((title) => `'${title.replaceAll("'", "''")}'`)
  const requested: string[][] = []
  const urls: string[] = []
  const checked = <T>(result: T | null): T => {
    if (result === null) {
      throw new Error('Unexpected Google response')
    }
    return result
  }
  const api: GoogleApi = {
    email: 'reader@example.test',
    find: async (service, _url, read) =>
      checked(
        read(
          service === 'drive'
            ? { id: ID, name: 'Sales', mimeType: 'application/vnd.google-apps.spreadsheet' }
            : {
                spreadsheetId: ID,
                properties: { title: 'Sales' },
                sheets: titles.map((title) => ({ properties: { title } }))
              }
        )
      ),
    get: async (_service, address, read) => {
      urls.push(address)
      const ranges = new URL(address).searchParams.getAll('ranges')
      requested.push(ranges)
      return checked(
        read({
          valueRanges: ranges.map((range) => {
            const index = quoted.indexOf(range)
            return {
              range: `${range}!A1:A1`,
              ...(index % 17 === 0 ? {} : { values: [[`value-${index}`]] })
            }
          })
        })
      )
    },
    send: async () => {
      throw new Error('Unexpected write')
    },
    bytes: async () => {
      throw new Error('Unexpected download')
    }
  }

  const view = await readDrive(api, { ref: ID })

  expect(view.text).toBe(
    titles
      .map(
        (title, index) =>
          `## ${title}\n${index % 17 === 0 ? '(empty)' : `row | A\n1 | value-${index}`}`
      )
      .join('\n\n')
  )
  expect(requested.flat()).toEqual(quoted)
  expect(urls.length).toBeGreaterThan(1)
  expect(urls.every((url) => Buffer.byteLength(url) <= 8 * 1024)).toBe(true)
})
