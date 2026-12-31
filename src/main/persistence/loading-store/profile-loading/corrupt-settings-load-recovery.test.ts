import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import { StoreRuntimeState } from '../store-runtime-state'
import { LoadedCohortMigrationOperations } from './loaded-cohort-migrations'
import { LoadedStateParsingOperations } from './loaded-state-parsing'
import {
  closeTestStores,
  createStore,
  dataFile,
  readPersistedStateJson,
  testState,
  writePersistedStateJson
} from '../../persistence-test-harness'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(plaintext, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8')
  }
}))

vi.mock('../../../telemetry/client', () => ({ track: vi.fn() }))

const VALID_CODEX_ACCOUNT = {
  id: 'codex-1',
  email: 'dev@example.com',
  managedHomePath: '/home/dev/.codex-1',
  createdAt: 1000,
  updatedAt: 2000,
  lastAuthenticatedAt: 2000
}

function seedDamagedSqliteProfile(
  settingsPatch: Record<string, unknown>,
  rawSettingsExtraJson = ''
): void {
  const defaults = getDefaultPersistedState(testState.dir)
  const settingsJson = JSON.stringify({ ...defaults.settings, ...settingsPatch })
  const patchedSettingsJson = rawSettingsExtraJson
    ? `${settingsJson.slice(0, -1)},${rawSettingsExtraJson}}`
    : settingsJson
  const rootJson = JSON.stringify({ ...defaults, settings: '__SETTINGS_PLACEHOLDER__' }).replace(
    '"__SETTINGS_PLACEHOLDER__"',
    patchedSettingsJson
  )
  writePersistedStateJson(dataFile(), rootJson)
}

describe('corrupt settings startup recovery (STA-6266)', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-corrupt-settings-'))
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('recovers from startup-bricking overrides, null sourceControlAi, and corrupt siblings across restarts', async () => {
    seedDamagedSqliteProfile(
      {
        agentCmdOverrides: 'corrupt-string',
        agentYoloDefaultsMigrated: false,
        sourceControlAi: null,
        voice: {
          enabled: 'yes',
          sttModel: 12345,
          modelsDir: '/custom/models',
          dictationLanguage: 'es',
          removeFillerWords: false
        },
        codexManagedAccounts: [VALID_CODEX_ACCOUNT, { bogus: 'not-an-account' }],
        claudeManagedAccounts: 'not-an-array',
        opencodeSessionCookie: 12345,
        httpProxyUrl: { bad: true },
        futureSettingFromNewerOrca: { version: 2 }
      },
      '"__proto__":{"polluted":true},"constructor":{"bad":true}'
    )

    const store1 = createStore()
    const loaded1 = store1.getSettings()
    expect(loaded1.agentCmdOverrides).toEqual({})
    expect(loaded1.agentYoloDefaultsMigrated).toBe(true)
    expect(loaded1.sourceControlAi?.enabled).toBe(true)
    expect(loaded1.voice?.enabled).toBe(false)
    expect(loaded1.voice?.sttModel).toBe('')
    expect(loaded1.voice?.modelsDir).toBe('/custom/models')
    expect(loaded1.voice?.dictationLanguage).toBe('es')
    expect(loaded1.voice?.removeFillerWords).toBe(false)
    expect(loaded1.codexManagedAccounts).toEqual([VALID_CODEX_ACCOUNT])
    expect(loaded1.claudeManagedAccounts).toEqual([])
    expect(loaded1.opencodeSessionCookie).toBe('')
    expect(loaded1.httpProxyUrl).toBe('')
    expect(Object.hasOwn(loaded1, '__proto__')).toBe(false)
    expect(Object.hasOwn(loaded1, 'constructor')).toBe(false)
    expect(Reflect.get(loaded1, 'futureSettingFromNewerOrca')).toEqual({ version: 2 })

    await store1.flushPendingOrThrowAsync()
    await closeTestStores()

    // Reopening the repaired profile (with its preserved future key) must not schedule another repair save.
    const verifyRuntime = new StoreRuntimeState({ dataFile: dataFile() })
    new LoadedStateParsingOperations(
      verifyRuntime,
      new LoadedCohortMigrationOperations(verifyRuntime)
    ).loadFromAuthority(readPersistedStateJson())
    expect(verifyRuntime.load.needsSave).toBe(false)

    const store2 = createStore()
    const loaded2 = store2.getSettings()
    expect(loaded2.agentCmdOverrides).toEqual({})
    expect(loaded2.voice?.modelsDir).toBe('/custom/models')
    expect(loaded2.codexManagedAccounts).toEqual([VALID_CODEX_ACCOUNT])
    expect(Reflect.get(loaded2, 'futureSettingFromNewerOrca')).toEqual({ version: 2 })

    store2.updateSettings({ theme: 'dark' })
    await store2.flushPendingOrThrowAsync()
    await closeTestStores()

    const store3 = createStore()
    expect(store3.getSettings().theme).toBe('dark')
    expect(Reflect.get(store3.getSettings(), 'futureSettingFromNewerOrca')).toEqual({
      version: 2
    })
  })

  it('salvages valid command overrides and suppresses their automatic launch defaults while repairing corrupt entries', async () => {
    seedDamagedSqliteProfile({
      agentCmdOverrides: { claude: '/custom/claude', codex: 123, goose: '/custom/goose' },
      agentDefaultArgs: {},
      agentDefaultEnv: {},
      agentYoloDefaultsMigrated: false
    })

    const store1 = createStore()
    const settings1 = store1.getSettings()
    expect(settings1.agentCmdOverrides).toEqual({
      claude: '/custom/claude',
      goose: '/custom/goose'
    })
    expect(settings1.agentDefaultArgs?.claude).toBe('')
    expect(settings1.agentDefaultArgs?.codex).toBe('--dangerously-bypass-approvals-and-sandbox')
    expect(settings1.agentDefaultEnv?.goose).toEqual({})
    expect(settings1.agentYoloDefaultsMigrated).toBe(true)

    await store1.flushPendingOrThrowAsync()
    await closeTestStores()

    // Reopening the repaired profile (with its preserved future key) must not schedule another repair save.
    const verifyRuntime = new StoreRuntimeState({ dataFile: dataFile() })
    new LoadedStateParsingOperations(
      verifyRuntime,
      new LoadedCohortMigrationOperations(verifyRuntime)
    ).loadFromAuthority(readPersistedStateJson())
    expect(verifyRuntime.load.needsSave).toBe(false)

    const store2 = createStore()
    expect(store2.getSettings().agentCmdOverrides).toEqual({
      claude: '/custom/claude',
      goose: '/custom/goose'
    })
    expect(store2.getSettings().agentDefaultArgs?.claude).toBe('')
  })
})
