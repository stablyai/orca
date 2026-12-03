import { expect, it } from 'vitest'
import { formatSheetsRead } from '../../cli/google/google-files-format'
import type { GoogleApi } from './google-api-client'
import { readSheet } from './google-sheets'

it('keeps every returned row visible before advancing the Sheets range', async () => {
  const id = 'spreadsheet-123456789012345'
  for (const { values, title = 'Report', tabs = ['Data'], oversized = false } of [
    {
      values: [
        Array.from({ length: 200 }, (_, index) => `Column ${index + 1}`),
        ...Array.from({ length: 299 }, (_, index) => [`Row ${index + 99}: ${'x'.repeat(60)}`])
      ]
    },
    {
      values: [
        ...Array.from({ length: 20 }, (_, index) => [`Narrow ${index}`]),
        Array.from({ length: 200 }, (_, index) => `Wide ${index}`),
        ...Array.from({ length: 80 }, (_, index) => [`After ${index}`])
      ]
    },
    { values: Array.from({ length: 200 }, (_, index) => [`Row ${index}: ${'|\n'.repeat(40)}`]) },
    {
      title: 'Long title '.repeat(500),
      tabs: [
        'Data',
        ...Array.from({ length: 30 }, (_, index) => `Tab ${index}: ${'t'.repeat(70)}`)
      ],
      values: Array.from({ length: 100 }, (_, index) => [`Row ${index}: ${'>'.repeat(180)}`])
    },
    { values: [[`Large ${'x'.repeat(25_000)}`], ['tail']], oversized: true }
  ]) {
    const unexpected = () => Promise.reject(new Error('Unexpected Google call'))
    const api: GoogleApi = {
      email: 'reader@example.test',
      send: unexpected,
      bytes: unexpected,
      find: async (_service, _url, read) =>
        read({
          spreadsheetId: id,
          properties: { title },
          sheets: tabs.map((name) => ({
            properties: { title: name, gridProperties: { rowCount: 500, columnCount: 226 } }
          }))
        }),
      get: async (_service, url, read) => {
        const range = decodeURIComponent(new URL(url).pathname.split('/values/')[1] ?? '')
        const start = Number(/!AA(\d+)/.exec(range)?.[1] ?? 98)
        const answer = read({
          range: `'Data'!AA${start}:HR${97 + values.length}`,
          values: values.slice(start - 98)
        })
        if (answer === null) {
          throw new Error('Unreadable Sheets response')
        }
        return answer
      }
    }
    const collected: string[][] = []
    let range: string | undefined
    let pages = 0
    do {
      const page = await readSheet(api, { ref: id, tab: 'Data', ...(range ? { range } : {}) })
      const output = formatSheetsRead(page)
      if (oversized && collected.length === 0) {
        // Keep the existing one-row minimum and the complete cell in the JSON/RPC view.
        expect(page.values).toEqual([values[0]])
        expect(output).toContain('[Orca: truncated')
      } else {
        expect(output).not.toContain('[Orca: truncated')
      }
      expect(page.origin).toEqual({ row: 98 + collected.length, column: 27 })
      expect(page.values.length).toBeGreaterThan(0)
      collected.push(...page.values)
      range = page.nextRange
      if (range) {
        expect(range).toBe(`AA${98 + collected.length}:HR${97 + values.length}`)
      }
      pages++
      expect(pages).toBeLessThan(20)
    } while (range)
    expect(collected).toEqual(values)
    expect(pages).toBeGreaterThan(1)
  }
})
