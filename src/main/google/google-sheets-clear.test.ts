import { expect, it } from 'vitest'
import { clearSheet } from './google-sheets-clear'
import { sheetEditFixture } from './google-sheets-edit.test-fixture'

it('clears only values in the linked tab and refuses an unbounded or missing target', async () => {
  const { api, writes } = sheetEditFixture()
  const ref = 'https://docs.google.com/spreadsheets/d/sheets-edit-fixture/edit#gid=42'
  await clearSheet(api, { ref, range: '$b$2:$aa$10' })
  expect(writes).toEqual([
    {
      method: 'POST',
      url: "https://sheets.googleapis.com/v4/spreadsheets/sheets-edit-fixture/values/'Q4''s%20%E6%95%B0%E6%8D%AE'!B2%3AAA10:clear",
      json: {}
    }
  ])
  writes.length = 0
  await expect(clearSheet(api, { ref, range: 'A:A' })).rejects.toThrow('bounded')
  await expect(
    clearSheet(api, { ref: ref.replace('gid=42', 'gid=17'), range: 'A1' })
  ).rejects.toThrow('tab')
  expect(writes).toEqual([])
})
