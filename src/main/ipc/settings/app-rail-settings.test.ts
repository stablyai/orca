import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { handleSettingsSet } from './settings-set-handler'

vi.mock('electron', () => ({ nativeTheme: {} }))
vi.mock('./settings-update-side-effects', () => ({
  applySettingsUpdateSideEffects: async () => {}
}))

afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

it('keeps a native menu off/on edit made while Keep waits for admission', async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'rail-settings-'))
  const store = createStore()
  store.updateSettings({ experimentalAppRail: false, showTasksButton: true })
  const save = handleSettingsSet(
    store,
    undefined,
    { sender: { id: 7 } },
    {
      experimentalAppRail: true,
      experimentalActivityCenter: true,
      showTasksButton: false
    }
  )
  store.updateSettings({ showTasksButton: false }, { notifyListeners: true })
  store.updateSettings({ showTasksButton: true }, { notifyListeners: true })
  await expect(save).rejects.toThrow('App rail preferences changed')
  expect(store.getSettings()).toMatchObject({ experimentalAppRail: false, showTasksButton: true })
})
