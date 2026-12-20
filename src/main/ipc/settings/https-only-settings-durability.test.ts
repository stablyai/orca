import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  closeTestStores,
  createStore,
  readPersistedState,
  testState
} from '../../persistence/persistence-test-harness'
import { ProfileStateSqliteAuthority } from '../../persistence/profile-state/profile-state-sqlite-authority'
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

it('persists HTTPS-only before the settings reply confirms it', async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'https-only-settings-'))
  const store = createStore()

  await handleSettingsSet(
    store,
    undefined,
    { sender: { id: 7 } },
    { runtimePairingHttpsOnly: true }
  )

  expect(store.getSettings().runtimePairingHttpsOnly).toBe(true)
  expect(readPersistedState().settings.runtimePairingHttpsOnly).toBe(true)
})

it('rolls HTTPS-only back when the durable save fails', async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'https-only-settings-'))
  const store = createStore()
  await store.flushPendingOrThrowAsync()
  const write = vi
    .spyOn(ProfileStateSqliteAuthority.prototype, 'writeSerializedDomains')
    .mockImplementationOnce(() => {
      throw new Error('settings write failed')
    })
  try {
    await expect(
      handleSettingsSet(store, undefined, { sender: { id: 7 } }, { runtimePairingHttpsOnly: true })
    ).rejects.toThrow('settings write failed')
  } finally {
    write.mockRestore()
  }

  expect(store.getSettings().runtimePairingHttpsOnly).not.toBe(true)
  await store.flushPendingOrThrowAsync()
  await closeTestStores()
  expect(createStore().getSettings().runtimePairingHttpsOnly).not.toBe(true)
})
