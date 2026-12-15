import { expect, it } from 'vitest'
import { deleteSheetDimensions, insertSheetDimensions } from './google-sheets-dimensions'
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

it('never deletes an entire dimension or a range past the grid boundary', async () => {
  const { api, writes } = sheetEditFixture()
  const target = { ref: 'sheets-edit-fixture', tab: 'Archive' }
  await expect(
    deleteSheetDimensions(api, { ...target, axis: 'rows', start: 1, count: 20 })
  ).rejects.toThrow('every row')
  await expect(
    deleteSheetDimensions(api, { ...target, axis: 'columns', start: 1, count: 8 })
  ).rejects.toThrow('every column')
  await expect(
    deleteSheetDimensions(api, { ...target, axis: 'rows', start: 20, count: 2 })
  ).rejects.toThrow('beyond')
  expect(writes).toEqual([])
  await deleteSheetDimensions(api, { ...target, axis: 'columns', start: 7, count: 2 })
  expect(writes.map((write) => write.json)).toEqual([
    {
      requests: [
        {
          deleteDimension: {
            range: { sheetId: 0, dimension: 'COLUMNS', startIndex: 6, endIndex: 8 }
          }
        }
      ]
    }
  ])
})
