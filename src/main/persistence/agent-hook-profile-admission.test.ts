import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { profileStateDatabaseFile } from '../../shared/orca-profiles/profile-state-storage-paths'
import {
  closeTestStores,
  createStore,
  dataFile,
  readPersistedState,
  testState,
  writeDataFile,
  writePersistedStateJson
} from './persistence-test-harness'
import { updateAgentHookSettingsFromProfileState } from './profile-state/offline-access/profile-state-offline-settings'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-hook-profile-admission-'))
})

afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

function updateHooksOffline(enabled: boolean): void {
  updateAgentHookSettingsFromProfileState(
    {
      dataFile: dataFile(),
      databaseFile: profileStateDatabaseFile(testState.dir),
      profileId: 'persistence-test'
    },
    enabled
  )
}

it.each(['runtime', 'CLI'])('records nothing when %s makes the first save', async (writer) => {
  if (writer === 'CLI') {
    updateHooksOffline(false)
  } else {
    const store = createStore()
    expect(store.profileBornThisLoad).toBe(true)
    await store.flushAsync()
    await closeTestStores()
  }

  expect(readPersistedState().settings.agentHookAdmission).toBeUndefined()
  const reopened = createStore()
  expect(reopened.profileBornThisLoad).toBe(false)
  expect(reopened.getSettings().agentHookAdmission).toBeUndefined()
})

it.each([
  ['saved SQLite', { settings: { theme: 'dark' } }],
  ['legacy JSON', { settings: { telemetry: { optedIn: false } } }],
  ['settings-only CLI profile', { settings: { agentStatusHooksEnabled: false } }]
])('keeps a previously written %s on the legacy route', async (kind, saved) => {
  if (kind === 'legacy JSON') {
    writeDataFile(saved)
  } else {
    writePersistedStateJson(dataFile(), JSON.stringify(saved))
  }
  updateHooksOffline(true)
  const store = createStore()
  expect(store.profileBornThisLoad).toBe(false)
  await store.flushAsync()
  expect(readPersistedState().settings.agentHookAdmission).toBeUndefined()
})

it('rejects corrupt legacy bytes without recording candidacy', () => {
  writeFileSync(dataFile(), '{ invalid')
  expect(() => updateHooksOffline(true)).toThrow()
  expect(() => createStore()).toThrow()
})
