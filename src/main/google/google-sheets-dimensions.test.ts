import { expect, it } from 'vitest'
import { insertSheetDimensions } from './google-sheets-dimensions'
import { sheetEditFixture } from './google-sheets-edit.test-fixture'

it('inserts at one-based boundaries without inheriting from a nonexistent preceding row', async () => {
  const { api, writes } = sheetEditFixture()
  const target = { ref: 'sheets-edit-fixture', tab: 'Archive' }
  await insertSheetDimensions(api, { ...target, axis: 'rows', start: 1, count: 2 })
  await insertSheetDimensions(api, { ...target, axis: 'columns', start: 9, count: 3 })
  expect(writes.map((write) => write.json)).toEqual([
    {
      requests: [
        {
          insertDimension: {
            range: { sheetId: 0, dimension: 'ROWS', startIndex: 0, endIndex: 2 },
            inheritFromBefore: false
          }
        }
      ]
    },
    {
      requests: [
        {
          insertDimension: {
            range: { sheetId: 0, dimension: 'COLUMNS', startIndex: 8, endIndex: 11 },
            inheritFromBefore: true
          }
        }
      ]
    }
  ])
  writes.length = 0
  for (const [start, count] of [
    [0, 1],
    [1.5, 1],
    [1, 0],
    [22, 1],
    [2, Number.MAX_SAFE_INTEGER]
  ]) {
    await expect(
      insertSheetDimensions(api, { ...target, axis: 'rows', start, count })
    ).rejects.toThrow('positive whole')
  }
  expect(writes).toEqual([])
})
