import { expect, it } from 'vitest'
import type { GoogleApi } from './google-api-client'
import { readAllTabs } from './google-sheets-all-tabs'

const id = 'sheets-many-tabs-fixture'
const FRONT_END_URL_LIMIT = 16 * 1024
const EMPTY_TAB = 'Empty'

function sheetApi(titles: string[], urls: string[]): GoogleApi {
  const unexpected = async () => {
    throw new Error('Unexpected request')
  }
  return {
    email: 'owner@example.test',
    find: async (_service, _url, read) =>
      read({
        spreadsheetId: id,
        properties: { title: 'Records' },
        sheets: titles.map((title) => ({ properties: { title } }))
      }),
    get: async (_service, url, read) => {
      urls.push(url)
      if (url.length > FRONT_END_URL_LIMIT) {
        throw new Error('Request rejected')
      }
      const result = read({
        valueRanges: new URL(url).searchParams.getAll('ranges').map((range) => ({
          range: `${range}!A1`,
          ...(range === `'${EMPTY_TAB}'` ? {} : { values: [[range]] })
        }))
      })
      if (result === null) {
        throw new Error('Invalid fixture')
      }
      return result
    },
    send: unexpected,
    bytes: unexpected
  }
}

it('reads every tab in order when their names do not fit one request URL', async () => {
  const titles = Array.from({ length: 100 }, (_, index) => `${'表'.repeat(24)} '${index}'`)
  titles[50] = EMPTY_TAB
  const urls: string[] = []
  const sheet = await readAllTabs(sheetApi(titles, urls), id)
  expect(urls.length).toBeGreaterThan(1)
  expect(sheet.tabs.map((tab) => tab.title)).toEqual(titles)
  expect(sheet.tabs[49]?.values).toEqual([[`'${'表'.repeat(24)} ''49'''`]])
  expect(sheet.tabs[50]?.values).toEqual([])
  expect(sheet.tabs[99]?.values).toEqual([[`'${'表'.repeat(24)} ''99'''`]])

  const few: string[] = []
  await readAllTabs(sheetApi(['Data', 'Notes'], few), id)
  expect(few.length).toBe(1)

  const none: string[] = []
  await expect(readAllTabs(sheetApi(['Data', '𠀀'.repeat(700)], none), id)).rejects.toThrow(
    'too long to read'
  )
  expect(none).toEqual([])
})
