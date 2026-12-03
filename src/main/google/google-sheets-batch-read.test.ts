import { expect, it } from 'vitest'
import { GoogleToolError, type GoogleApi } from './google-api-client'
import { readDrive } from './google-drive-read'

const ID = 'spreadsheet123456789012345'

it('reads every spreadsheet tab through bounded URLs while preserving order and empty tabs', async () => {
  for (const titles of [
    Array.from({ length: 100 }, (_, index) => `${'销售明细'.repeat(6)} '${index}'`),
    ['First', "O'Brien ! notes", 'Last']
  ]) {
    const quoted = titles.map((title) => `'${title.replaceAll("'", "''")}'`)
    const expectedText = titles
      .map(
        (title, index) =>
          `## ${title}\n${index % 17 === 0 ? '(empty)' : `row | A\n1 | value-${index}`}`
      )
      .join('\n\n')
    const requested: string[][] = []
    const urls: string[] = []
    let active = 0
    let peak = 0
    let failAt = Infinity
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
      get: async (service, address, read) => {
        expect(service).toBe('sheets')
        const url = new URL(address)
        expect(url.pathname).toBe(`/v4/spreadsheets/${ID}/values:batchGet`)
        urls.push(address)
        // Model Google's documented practical front-end limit, not a Sheets range-count quota.
        if (Buffer.byteLength(address) > 16 * 1024) {
          throw new GoogleToolError('Request URL exceeds the front-end limit', 400)
        }
        const ranges = url.searchParams.getAll('ranges')
        requested.push(ranges)
        active += 1
        peak = Math.max(peak, active)
        await Promise.resolve()
        active -= 1
        if (urls.length === failAt) {
          throw new GoogleToolError('Batch temporarily unavailable', 503)
        }
        return checked(
          read({
            valueRanges: ranges.map((range) => {
              const index = quoted.indexOf(range)
              expect(index).toBeGreaterThanOrEqual(0)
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
    expect(view.text).toBe(expectedText)
    expect(view.source).toBe(`spreadsheet, ${titles.length} tabs`)
    expect(view.nextOffset).toBeUndefined()
    expect(requested.flat()).toEqual(quoted)
    expect(urls.every((url) => Buffer.byteLength(url) <= 8 * 1024)).toBe(true)
    expect(peak).toBe(1)
    if (titles.length === 100) {
      expect(urls.length).toBeGreaterThan(1)
      urls.length = 0
      requested.length = 0
      failAt = 2
      await expect(readDrive(api, { ref: ID })).rejects.toThrow('Batch temporarily unavailable')
      expect(urls).toHaveLength(2)
    } else {
      expect(urls).toHaveLength(1)
      // Preflight refuses one range that cannot fit, rather than repeatedly flushing empty batches.
      titles.push('长'.repeat(1_000))
      urls.length = 0
      await expect(readDrive(api, { ref: ID })).rejects.toThrow(
        'A spreadsheet range is too long to read in one request.'
      )
      expect(urls).toEqual([])
    }
  }
})
