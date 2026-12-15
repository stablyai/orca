import { expect, it } from 'vitest'
import { sortSheet } from './google-sheets-sort'
import { sheetEditFixture } from './google-sheets-edit.test-fixture'

it('sorts exactly the selected rectangle using an absolute column index and excludes the header', async () => {
  const { api, writes } = sheetEditFixture()
  const target = { ref: 'sheets-edit-fixture', tab: "Q4's 数据" }
  for (const range of ['B2:AA51', 'B2:AE10', 'B2:A10', 'B:AA']) {
    await expect(sortSheet(api, { ...target, range, column: 'B' })).rejects.toThrow()
  }
  for (const column of ['A', 'AB', '2']) {
    await expect(sortSheet(api, { ...target, range: 'B2:AA10', column })).rejects.toThrow()
  }
  expect(writes).toEqual([])
  await sortSheet(api, { ...target, range: '$b$2:$aa$10', column: 'aa', order: 'desc' })
  expect(writes.map((write) => write.json)).toEqual([
    {
      requests: [
        {
          sortRange: {
            range: {
              sheetId: 42,
              startRowIndex: 1,
              endRowIndex: 10,
              startColumnIndex: 1,
              endColumnIndex: 27
            },
            sortSpecs: [{ dimensionIndex: 26, sortOrder: 'DESCENDING' }]
          }
        }
      ]
    }
  ])
})
