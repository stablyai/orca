import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { ProfileStateSqliteAuthority } from '../../persistence/profile-state/profile-state-sqlite-authority'
import { ProfileStateWriterError } from '../../persistence/profile-state/writer/profile-state-writer-errors'
import { handleSettingsSet } from './settings-set-handler'

vi.mock('electron', () => ({ nativeTheme: {} }))
vi.mock('./settings-update-side-effects', () => ({
  applySettingsUpdateSideEffects: async () => {}
}))

afterEach(async () => {
  vi.restoreAllMocks()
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

it.each([
  new Error('disk full'),
  new ProfileStateWriterError('worker-exited', 'writer exited', 'indeterminate')
])('preserves a later matching Settings edit when Keep fails with $message', async (failure) => {
  testState.dir = mkdtempSync(join(tmpdir(), 'rail-settings-'))
  const store = createStore()
  store.updateSettings({ experimentalAppRail: false, showTasksButton: true })
  await store.flushPendingOrThrowAsync()
  const changed = vi.fn()
  store.onSettingsChanged(changed)
  vi.spyOn(ProfileStateSqliteAuthority.prototype, 'writeSerializedDomains').mockImplementationOnce(
    () => {
      store.updateSettings({ showTasksButton: false }, { notifyListeners: true })
      throw failure
    }
  )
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
  await expect(save).rejects.toThrow(failure.message)
  expect(changed).toHaveBeenCalledWith({ showTasksButton: false }, store.getSettings(), undefined)
  expect(store.getSettings()).toMatchObject({ experimentalAppRail: false, showTasksButton: false })
})
