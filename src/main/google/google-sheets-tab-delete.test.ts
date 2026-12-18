import { expect, it } from 'vitest'
import { deleteSheetTab } from './google-sheets-tab-mutations'
import { sheetEditFixture } from './google-sheets-edit.test-fixture'

it('requires an existing named tab and never removes the last tab', async () => {
  const { api, writes } = sheetEditFixture()
  const ref = 'sheets-edit-fixture'
  await expect(deleteSheetTab(api, { ref, tab: ' ' })).rejects.toThrow('--tab')
  await expect(deleteSheetTab(api, { ref, tab: 'Missing' })).rejects.toThrow('tab')
  expect(writes).toEqual([])
  await deleteSheetTab(api, { ref, tab: 'Archive' })
  expect(writes.map((write) => write.json)).toEqual([
    { requests: [{ deleteSheet: { sheetId: 0 } }] }
  ])

  const onlyTab = sheetEditFixture([
    { sheetId: 0, title: 'Only', gridProperties: { rowCount: 1, columnCount: 1 } }
  ])
  await expect(deleteSheetTab(onlyTab.api, { ref, tab: 'Only' })).rejects.toThrow('last tab')
  expect(onlyTab.writes).toEqual([])
})
