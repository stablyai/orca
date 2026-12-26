import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { getDefaultPersistedState } from '../../../../shared/orca-profiles/constants'
import { getSecretStore, setSecretStore } from '../../../../shared/secure-storage/secret-store'
import {
  closeTestStores,
  createSqliteTestStore,
  readPersistedStateJson,
  testState,
  writePersistedStateJson
} from '../../persistence-test-harness'
import { Store } from '../store'

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-opencode-go-key-'))
  installFakeAppEnvironment({ getPath: () => testState.dir })
})

afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

const profileFile = (profile: string): string =>
  join(testState.dir, 'profiles', profile, 'orca-data.json')

function seedProfile(profile: string, key: string): void {
  const state = getDefaultPersistedState(testState.dir)
  const opencodeGoApiKey = getSecretStore().encryptString(key).toString('base64')
  writePersistedStateJson(
    profileFile(profile),
    JSON.stringify({ ...state, settings: { ...state.settings, opencodeGoApiKey } })
  )
}

function savedProfileKey(profile: string): string | null {
  const sealed = JSON.parse(readPersistedStateJson(profileFile(profile))).settings.opencodeGoApiKey
  return sealed ? getSecretStore().decryptString(Buffer.from(sealed, 'base64')) : null
}

it('drops a profile key only once the machine-wide store holds that same key', async () => {
  let machineKey: string | null = null
  async function launch(profile: string): Promise<void> {
    const store = createSqliteTestStore(Store, { dataFile: profileFile(profile) })
    await store.parts.preferences.migrateLegacyOpenCodeGoApiKey({
      has: () => machineKey !== null,
      read: () => machineKey,
      save: (key) => {
        machineKey = key
      }
    })
    // An unrelated save must not lose a parked key either.
    store.updateSettings({ terminalFontSize: 17 })
    await store.flushAsync()
    expect(store.getSettings()).not.toHaveProperty('opencodeGoApiKey')
    await closeTestStores()
  }
  seedProfile('first', 'sk-first')
  seedProfile('second', 'sk-second')
  seedProfile('duplicate', 'sk-first')

  await launch('first')
  await launch('second')
  await launch('second')
  await launch('duplicate')

  expect(machineKey).toBe('sk-first')
  expect(savedProfileKey('first')).toBeNull()
  expect(savedProfileKey('second')).toBe('sk-second')
  expect(savedProfileKey('duplicate')).toBeNull()

  // Clearing the machine-wide key must not bring the parked one back into use.
  machineKey = null
  await launch('second')
  expect(machineKey).toBeNull()
  expect(savedProfileKey('second')).toBe('sk-second')

  // A new key saved by an older build after a rollback is not the one that lost.
  const saved = JSON.parse(readPersistedStateJson(profileFile('second')))
  saved.settings.opencodeGoApiKey = getSecretStore()
    .encryptString('sk-after-rollback')
    .toString('base64')
  rmSync(dirname(profileFile('second')), { recursive: true })
  writePersistedStateJson(profileFile('second'), JSON.stringify(saved))
  await launch('second')
  expect(machineKey).toBe('sk-after-rollback')
  expect(savedProfileKey('second')).toBeNull()
})

it('keeps a cleared key cleared once a keyring seals the parked plaintext one', async () => {
  let machineKey: string | null = 'sk-machine'
  const secrets = getSecretStore()
  async function launch(keyring: boolean): Promise<void> {
    setSecretStore({ ...secrets, isEncryptionAvailable: () => keyring })
    const store = createSqliteTestStore(Store, { dataFile: profileFile('plain') })
    await store.parts.preferences.migrateLegacyOpenCodeGoApiKey({
      has: () => machineKey !== null,
      read: () => machineKey,
      save: (key) => {
        machineKey = key
      }
    })
    await store.flushAsync()
    await closeTestStores()
  }
  const state = getDefaultPersistedState(testState.dir)
  const settings = { ...state.settings, opencodeGoApiKey: 'sk-parked' }
  writePersistedStateJson(profileFile('plain'), JSON.stringify({ ...state, settings }))

  await launch(false)
  machineKey = null
  for (const keyring of [false, true, true, false, true]) {
    await launch(keyring)
    expect(machineKey).toBeNull()
  }
  expect(savedProfileKey('plain')).toBe('sk-parked')
})
