import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { closeTestStores, createStore, testState } from '../persistence-test-harness'

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-folder-row-color-'))
})

afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

it('keeps a folder workspace row color across a restart and forgets it once cleared', async () => {
  const store = createStore()
  const group = store.createProjectGroup({
    name: 'Notes',
    parentPath: testState.dir,
    connectionId: null,
    parentGroupId: null,
    createdFrom: 'manual'
  })
  const folder = store.createFolderWorkspace({
    projectGroupId: group.id,
    folderPath: testState.dir
  })
  store.updateFolderWorkspace(folder.id, { rowColor: '#14B8A6' })
  await store.flushAsync()
  await closeTestStores()

  const reopened = createStore()
  expect(reopened.getFolderWorkspace(folder.id)?.rowColor).toBe('#14b8a6')
  reopened.updateFolderWorkspace(folder.id, { rowColor: '' })
  await reopened.flushAsync()
  await closeTestStores()

  expect(createStore().getFolderWorkspace(folder.id)).not.toHaveProperty('rowColor')
})
