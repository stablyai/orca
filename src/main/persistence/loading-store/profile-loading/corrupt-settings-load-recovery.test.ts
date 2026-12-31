import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import {
  isClaudeManagedAccount,
  isCodexManagedAccount,
  salvageLoadedAccountList,
  salvageLoadedCodexManagedAccount
} from '#shared/settings/desktop-settings-value-checks'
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

  it('preserves nested future keys on accounts, dictation terms, sourceControlAi, and ui without requesting a save', async () => {
    seedDamagedSqliteProfile({})
    const seedStore = createStore()
    await seedStore.flushPendingOrThrowAsync()
    await closeTestStores()

    const settled = JSON.parse(readPersistedStateJson())
    const codexWithFuture = {
      ...VALID_CODEX_ACCOUNT,
      future: 1,
      chatgptUser: {
        id: 'chatgpt-1',
        email: 'dev@example.com',
        lastAuthenticatedAt: 2000,
        futureIdentity: 'keep'
      }
    }
    const claudeWithFuture = {
      id: 'claude-1',
      email: 'dev@example.com',
      managedAuthPath: '/home/dev/.claude-1',
      authMethod: 'subscription-oauth',
      createdAt: 1000,
      updatedAt: 2000,
      lastAuthenticatedAt: 2000,
      future: 2,
      claudeUser: { id: 'cu-1', organizationUuid: 'org-1', futureClaude: true }
    }
    // Strict write validators still reject unknown keys while persisted load preserves them.
    expect(isCodexManagedAccount(codexWithFuture)).toBe(false)
    expect(isClaudeManagedAccount(claudeWithFuture)).toBe(false)
    const healthyList = [codexWithFuture]
    const listResult = salvageLoadedAccountList(healthyList, salvageLoadedCodexManagedAccount)
    expect(listResult.accounts).toBe(healthyList)
    expect(listResult.repaired).toBe(false)

    settled.settings.codexManagedAccounts = [codexWithFuture]
    settled.settings.claudeManagedAccounts = [claudeWithFuture]
    settled.settings.voice.dictationTerms = [{ term: 'Orca', heardAs: 'orka', future: 1 }]
    settled.settings.sourceControlAi = {
      ...settled.settings.sourceControlAi,
      future: 1,
      prCreationDefaults: {
        ...settled.settings.sourceControlAi.prCreationDefaults,
        draft: true,
        futurePr: 1
      },
      actions: {
        ...settled.settings.sourceControlAi.actions,
        commitMessage: {
          ...settled.settings.sourceControlAi.actions.commitMessage,
          futureRecipe: 1
        },
        futureAction: { commandInputTemplate: 'future' }
      }
    }
    settled.ui = { ...settled.ui, futureUiExtension: 'keep' }
    writePersistedStateJson(dataFile(), JSON.stringify(settled))

    const runtime = new StoreRuntimeState({ dataFile: dataFile() })
    const loaded = new LoadedStateParsingOperations(
      runtime,
      new LoadedCohortMigrationOperations(runtime)
    ).loadFromAuthority(readPersistedStateJson())
    expect(runtime.load.needsSave).toBe(false)
    expect(loaded.settings.codexManagedAccounts).toEqual([codexWithFuture])
    expect(loaded.settings.claudeManagedAccounts).toEqual([claudeWithFuture])
    expect(loaded.settings.voice?.dictationTerms).toEqual([
      { term: 'Orca', heardAs: 'orka', future: 1 }
    ])
    expect(loaded.settings.sourceControlAi?.prCreationDefaults?.draft).toBe(true)
    expect(Reflect.get(loaded.settings.sourceControlAi ?? {}, 'future')).toBe(1)
    expect(Reflect.get(loaded.settings.sourceControlAi?.actions ?? {}, 'futureAction')).toEqual({
      commandInputTemplate: 'future'
    })
    expect(
      Reflect.get(loaded.settings.sourceControlAi?.actions?.commitMessage ?? {}, 'futureRecipe')
    ).toBe(1)
    expect(Reflect.get(loaded.ui, 'futureUiExtension')).toBe('keep')

    const reopened = createStore()
    reopened.updateSettings({ theme: 'dark' })
    await reopened.flushPendingOrThrowAsync()
    await closeTestStores()

    const afterRestart = createStore()
    expect(afterRestart.getSettings().codexManagedAccounts).toEqual([codexWithFuture])
    expect(afterRestart.getSettings().sourceControlAi?.prCreationDefaults?.draft).toBe(true)
    expect(Reflect.get(afterRestart.getSettings().sourceControlAi ?? {}, 'future')).toBe(1)
  })

  it('repairs malformed dictation mode, nested sourceControlAi entries, and reserved UI/account keys while keeping valid siblings', async () => {
    seedDamagedSqliteProfile({})
    const seedStore = createStore()
    await seedStore.flushPendingOrThrowAsync()
    await closeTestStores()

    const settled = JSON.parse(readPersistedStateJson())
    settled.settings.voice.dictationMode = 123
    settled.settings.voice.dictationHoldToRecord = 'bad'
    settled.settings.sourceControlAi.prCreationDefaults = { draft: true, useTemplate: 'bad' }
    settled.settings.sourceControlAi.actions.pullRequest = {
      commandInputTemplate: 'keep-pr-template'
    }
    settled.settings.sourceControlAi.actions.fixChecks = 'corrupt'
    settled.settings.codexManagedAccounts = [VALID_CODEX_ACCOUNT]
    settled.ui = { ...settled.ui, futureUiExtension: 'keep' }
    const rawJson = JSON.stringify(settled)
      .replace(
        '"futureUiExtension":"keep"',
        '"futureUiExtension":"keep","__proto__":{"p":1},"constructor":{"c":1},"prototype":{"pr":1}'
      )
      .replace('"id":"codex-1"', '"id":"codex-1","__proto__":{"p":1}')
    writePersistedStateJson(dataFile(), rawJson)

    const probeRuntime = new StoreRuntimeState({ dataFile: dataFile() })
    const probed = new LoadedStateParsingOperations(
      probeRuntime,
      new LoadedCohortMigrationOperations(probeRuntime)
    ).loadFromAuthority(readPersistedStateJson())
    expect(probeRuntime.load.needsSave).toBe(true)
    expect(probed.settings.voice?.dictationMode).toBe('toggle')
    expect(probed.settings.voice?.dictationHoldToRecord).toBe(false)
    expect(probed.settings.sourceControlAi?.prCreationDefaults?.draft).toBe(true)
    expect(probed.settings.sourceControlAi?.prCreationDefaults?.useTemplate).toBe(false)
    expect(probed.settings.sourceControlAi?.actions?.pullRequest?.commandInputTemplate).toBe(
      'keep-pr-template'
    )
    expect(probed.settings.codexManagedAccounts).toEqual([VALID_CODEX_ACCOUNT])
    expect(Object.hasOwn(probed.settings.codexManagedAccounts?.[0] ?? {}, '__proto__')).toBe(false)
    expect(Object.hasOwn(probed.ui, '__proto__')).toBe(false)
    expect(Object.hasOwn(probed.ui, 'constructor')).toBe(false)
    expect(Object.hasOwn(probed.ui, 'prototype')).toBe(false)
    expect(Reflect.get(probed.ui, 'futureUiExtension')).toBe('keep')

    const store1 = createStore()
    await store1.flushPendingOrThrowAsync()
    await closeTestStores()

    const verifyRuntime = new StoreRuntimeState({ dataFile: dataFile() })
    new LoadedStateParsingOperations(
      verifyRuntime,
      new LoadedCohortMigrationOperations(verifyRuntime)
    ).loadFromAuthority(readPersistedStateJson())
    expect(verifyRuntime.load.needsSave).toBe(false)

    // Legacy 'auto' migration and absent dictation fields remain untouched without flagging repair.
    const clean = JSON.parse(readPersistedStateJson())
    clean.settings.voice.dictationMode = 'auto'
    delete clean.settings.voice.dictationHoldToRecord
    const legacyRuntime = new StoreRuntimeState({ dataFile: dataFile() })
    const legacyLoaded = new LoadedStateParsingOperations(
      legacyRuntime,
      new LoadedCohortMigrationOperations(legacyRuntime)
    ).loadFromAuthority(JSON.stringify(clean))
    expect(legacyRuntime.load.needsSave).toBe(false)
    expect(legacyLoaded.settings.voice?.dictationMode).toBe('toggle')
    expect(legacyLoaded.settings.voice?.dictationHoldToRecord).toBe(true)
  })

  it('isolates blank model choices and >32 options in launchPreferences.modelSelection without throwing', async () => {
    seedDamagedSqliteProfile({})
    const seedStore = createStore()
    await seedStore.flushPendingOrThrowAsync()
    await closeTestStores()
    const baseSettled = JSON.parse(readPersistedStateJson())

    // Blank/whitespace codex model choice is dropped while preserving valid sibling options.
    const blankCase = structuredClone(baseSettled)
    blankCase.settings.sourceControlAi.actions.fixChecks = {
      commandInputTemplate: '{basePrompt}',
      agentId: 'codex',
      launchPreferences: {
        agentId: 'codex',
        modelSelection: {
          base: 'default',
          model: { agentId: 'codex', value: '   ' },
          options: { effort: { agentId: 'codex', value: 'high' } }
        }
      }
    }
    const blankRuntime = new StoreRuntimeState({ dataFile: dataFile() })
    const blankLoaded = new LoadedStateParsingOperations(
      blankRuntime,
      new LoadedCohortMigrationOperations(blankRuntime)
    ).loadFromAuthority(JSON.stringify(blankCase))
    expect(blankRuntime.load.needsSave).toBe(true)
    expect(
      blankLoaded.settings.sourceControlAi?.actions?.fixChecks?.launchPreferences?.modelSelection
    ).toEqual({
      base: 'default',
      options: { effort: { agentId: 'codex', value: 'high' } }
    })

    // 33 options (>32 bound) are dropped while preserving the valid model choice.
    const tooManyOptions = Object.fromEntries(
      Array.from({ length: 33 }, (_, i) => [`opt${i}`, { agentId: 'codex', value: `v${i}` }])
    )
    const oversizedCase = structuredClone(baseSettled)
    oversizedCase.settings.sourceControlAi.actions.fixChecks = {
      commandInputTemplate: '{basePrompt}',
      agentId: 'codex',
      launchPreferences: {
        agentId: 'codex',
        modelSelection: {
          base: 'default',
          model: { agentId: 'codex', value: 'gpt-5' },
          options: tooManyOptions
        }
      }
    }
    writePersistedStateJson(dataFile(), JSON.stringify(oversizedCase))
    const oversizedRuntime = new StoreRuntimeState({ dataFile: dataFile() })
    const oversizedLoaded = new LoadedStateParsingOperations(
      oversizedRuntime,
      new LoadedCohortMigrationOperations(oversizedRuntime)
    ).loadFromAuthority(readPersistedStateJson())
    expect(oversizedRuntime.load.needsSave).toBe(true)
    expect(
      oversizedLoaded.settings.sourceControlAi?.actions?.fixChecks?.launchPreferences
        ?.modelSelection
    ).toEqual({
      base: 'default',
      model: { agentId: 'codex', value: 'gpt-5' }
    })

    const repairedStore = createStore()
    await repairedStore.flushPendingOrThrowAsync()
    await closeTestStores()
    const verifyRuntime = new StoreRuntimeState({ dataFile: dataFile() })
    new LoadedStateParsingOperations(
      verifyRuntime,
      new LoadedCohortMigrationOperations(verifyRuntime)
    ).loadFromAuthority(readPersistedStateJson())
    expect(verifyRuntime.load.needsSave).toBe(false)
  })

  it('preserves nested future keys on settled launchPreferences and modelSelection without requesting a save', async () => {
    const defaults = getDefaultPersistedState(testState.dir)
    seedDamagedSqliteProfile({
      sourceControlAi: {
        ...defaults.settings.sourceControlAi,
        actions: {
          ...defaults.settings.sourceControlAi?.actions,
          fixChecks: {
            commandInputTemplate: '{basePrompt}',
            agentId: 'codex',
            launchPreferences: {
              agentId: 'codex',
              modelSelection: {
                base: 'default',
                model: { agentId: 'codex', value: 'gpt-5' }
              }
            }
          }
        }
      }
    })
    const seedStore = createStore()
    await seedStore.flushPendingOrThrowAsync()
    await closeTestStores()

    const settled = JSON.parse(readPersistedStateJson())
    settled.settings.sourceControlAi.actions.fixChecks.launchPreferences.futurePref = 'keep-pref'
    settled.settings.sourceControlAi.actions.fixChecks.launchPreferences.modelSelection.futureSelection =
      'keep-selection'
    writePersistedStateJson(dataFile(), JSON.stringify(settled))

    const runtime = new StoreRuntimeState({ dataFile: dataFile() })
    const loaded = new LoadedStateParsingOperations(
      runtime,
      new LoadedCohortMigrationOperations(runtime)
    ).loadFromAuthority(readPersistedStateJson())
    expect(runtime.load.needsSave).toBe(false)
    const prefs = loaded.settings.sourceControlAi?.actions?.fixChecks?.launchPreferences
    expect(Reflect.get(prefs ?? {}, 'futurePref')).toBe('keep-pref')
    expect(Reflect.get(prefs?.modelSelection ?? {}, 'futureSelection')).toBe('keep-selection')

    const reopened = createStore()
    reopened.updateSettings({ theme: 'dark' })
    await reopened.flushPendingOrThrowAsync()
    await closeTestStores()

    const afterRestart = createStore().getSettings()
    const persistedPrefs = afterRestart.sourceControlAi?.actions?.fixChecks?.launchPreferences
    expect(Reflect.get(persistedPrefs ?? {}, 'futurePref')).toBe('keep-pref')
    expect(Reflect.get(persistedPrefs?.modelSelection ?? {}, 'futureSelection')).toBe(
      'keep-selection'
    )
  })

  it('preserves valid legacy customPrompt when discoveredModelsByAgent is malformed', async () => {
    seedDamagedSqliteProfile({})
    const seedStore = createStore()
    await seedStore.flushPendingOrThrowAsync()
    await closeTestStores()

    const baseSettled = JSON.parse(readPersistedStateJson())
    baseSettled.settings.sourceControlAi.discoveredModelsByAgent = {
      claude: [{ id: 'claude-4', label: 'Claude 4' }]
    }

    const cleanControl = structuredClone(baseSettled)
    cleanControl.settings.commitMessageAi = {
      ...cleanControl.settings.commitMessageAi,
      customPrompt: 'Use conventional commits'
    }
    const cleanRuntime = new StoreRuntimeState({ dataFile: dataFile() })
    const cleanLoaded = new LoadedStateParsingOperations(
      cleanRuntime,
      new LoadedCohortMigrationOperations(cleanRuntime)
    ).loadFromAuthority(JSON.stringify(cleanControl))

    const damaged = structuredClone(baseSettled)
    damaged.settings.commitMessageAi = {
      ...damaged.settings.commitMessageAi,
      customPrompt: 'Use conventional commits',
      discoveredModelsByAgent: 123
    }
    const damagedRuntime = new StoreRuntimeState({ dataFile: dataFile() })
    const damagedLoaded = new LoadedStateParsingOperations(
      damagedRuntime,
      new LoadedCohortMigrationOperations(damagedRuntime)
    ).loadFromAuthority(JSON.stringify(damaged))

    expect(damagedRuntime.load.needsSave).toBe(true)
    expect(damagedLoaded.settings.sourceControlAi?.instructionsByOperation.commitMessage).toBe(
      'Use conventional commits'
    )
    expect(
      damagedLoaded.settings.sourceControlAi?.actions?.commitMessage?.commandInputTemplate
    ).toBe(cleanLoaded.settings.sourceControlAi?.actions?.commitMessage?.commandInputTemplate)
    expect(damagedLoaded.settings.commitMessageAi?.customPrompt).toBe('Use conventional commits')
    expect(damagedLoaded.settings.sourceControlAi?.discoveredModelsByAgent).toEqual({
      claude: [{ id: 'claude-4', label: 'Claude 4' }]
    })
  })

  it('preserves text-action launchPreferences that inherit agentId from the recipe without requesting a save', async () => {
    seedDamagedSqliteProfile({})
    const seedStore = createStore()
    await seedStore.flushPendingOrThrowAsync()
    await closeTestStores()

    const settled = JSON.parse(readPersistedStateJson())
    settled.settings.sourceControlAi.actions.pullRequest = {
      agentId: 'codex',
      launchPreferences: { model: 'gpt-5' }
    }
    const runtime = new StoreRuntimeState({ dataFile: dataFile() })
    const loaded = new LoadedStateParsingOperations(
      runtime,
      new LoadedCohortMigrationOperations(runtime)
    ).loadFromAuthority(JSON.stringify(settled))

    expect(runtime.load.needsSave).toBe(false)
    expect(loaded.settings.sourceControlAi?.actions?.pullRequest?.launchPreferences).toEqual({
      agentId: 'codex',
      model: 'gpt-5'
    })
  })

  it('drops launch-action launchPreferences missing agentId instead of throwing during loadFromAuthority', async () => {
    seedDamagedSqliteProfile({})
    const seedStore = createStore()
    await seedStore.flushPendingOrThrowAsync()
    await closeTestStores()

    const settled = JSON.parse(readPersistedStateJson())
    settled.settings.sourceControlAi.actions.fixChecks = {
      agentId: 'codex',
      launchPreferences: { modelSelection: { base: 'default' } }
    }
    const runtime = new StoreRuntimeState({ dataFile: dataFile() })
    const loaded = new LoadedStateParsingOperations(
      runtime,
      new LoadedCohortMigrationOperations(runtime)
    ).loadFromAuthority(JSON.stringify(settled))

    expect(runtime.load.needsSave).toBe(true)
    expect(loaded.settings.sourceControlAi?.actions?.fixChecks?.agentId).toBe('codex')
    expect(loaded.settings.sourceControlAi?.actions?.fixChecks?.launchPreferences).toBeUndefined()
  })

  it('repairs damaged scalar and pre-normalized fields while preserving valid siblings and future top-level/nested keys without spurious saves', async () => {
    seedDamagedSqliteProfile({})
    const seedStore = createStore()
    await seedStore.flushPendingOrThrowAsync()
    await closeTestStores()

    const settled = JSON.parse(readPersistedStateJson())
    Object.assign(settled.settings, {
      theme: 'corrupt-theme',
      diffDefaultView: 'invalid-view',
      branchPrefix: 'bogus',
      terminalFontSize: -999,
      terminalFontWeight: 'not-a-weight',
      terminalInactivePaneOpacity: 'not-a-number',
      editorAutoSaveDelayMs: null,
      nestWorkspaces: 'yes',
      agentStatusHooksEnabled: 'nope',
      localAccountRuntime: 'mars',
      terminalGpuAcceleration: 'warp-drive',
      sourceControlViewMode: 'matrix',
      prAutoRefresh: 'every-microsecond',
      defaultTuiAgent: 'bogus-agent',
      appIcon: 'bogus-icon',
      editorMinimapEnabled: true,
      terminalFontFamily: 'JetBrains Mono',
      futureTopLevelPref: { v: 2 },
      notifications: { ...settled.settings.notifications, enabled: false, futureNotifFlag: true },
      unifiedSidebarView: { workspaces: true, futureViewOpt: 1 },
      threadRowDisplay: { workspaceName: false, futureCol: true },
      worktreeVisibilityDefaults: { external: 'show', futureVis: true },
      automaticAccountSwitchingByProvider: { codex: false, future: false },
      customAcpAgents: [
        { id: 'myagent', name: 'My Agent', command: 'test', args: [], future: true }
      ]
    })
    writePersistedStateJson(dataFile(), JSON.stringify(settled))

    const probeRuntime = new StoreRuntimeState({ dataFile: dataFile() })
    const probed = new LoadedStateParsingOperations(
      probeRuntime,
      new LoadedCohortMigrationOperations(probeRuntime)
    ).loadFromAuthority(readPersistedStateJson())
    expect(probeRuntime.load.needsSave).toBe(true)
    expect(probed.settings.theme).toBe('system')
    expect(probed.settings.diffDefaultView).toBe('inline')
    expect(probed.settings.branchPrefix).toBe('git-username')
    expect(probed.settings.terminalFontSize).toBeGreaterThan(0)
    expect(typeof probed.settings.terminalFontWeight).toBe('number')
    expect(typeof probed.settings.terminalInactivePaneOpacity).toBe('number')
    expect(typeof probed.settings.editorAutoSaveDelayMs).toBe('number')
    expect(probed.settings.nestWorkspaces).toBe(true)
    expect(typeof probed.settings.agentStatusHooksEnabled).toBe('boolean')
    expect(probed.settings.localAccountRuntime).toBe('auto')
    expect(probed.settings.terminalGpuAcceleration).toBe('auto')
    expect(probed.settings.sourceControlViewMode).toBe('list')
    expect(probed.settings.prAutoRefresh).toBe('default')
    expect(probed.settings.defaultTuiAgent).toBeNull()
    expect(probed.settings.appIcon).toBe('classic')
    expect(probed.settings.editorMinimapEnabled).toBe(true)
    expect(probed.settings.terminalFontFamily).toBe('JetBrains Mono')
    expect(Reflect.get(probed.settings, 'futureTopLevelPref')).toEqual({ v: 2 })
    expect(Reflect.get(probed.settings.notifications, 'futureNotifFlag')).toBe(true)
    expect(Reflect.get(probed.settings.unifiedSidebarView ?? {}, 'futureViewOpt')).toBe(1)
    expect(Reflect.get(probed.settings.threadRowDisplay ?? {}, 'futureCol')).toBe(true)
    expect(probed.settings.automaticAccountSwitchingByProvider).toEqual({
      codex: false,
      future: false
    })
    expect(probed.settings.customAcpAgents).toEqual([
      { id: 'myagent', name: 'My Agent', command: 'test', args: [], future: true }
    ])

    const repairedStore = createStore()
    await repairedStore.flushPendingOrThrowAsync()
    await closeTestStores()

    // Reopening the repaired profile with preserved future top-level/nested keys must not schedule another repair save.
    const cleanRuntime = new StoreRuntimeState({ dataFile: dataFile() })
    const cleanLoaded = new LoadedStateParsingOperations(
      cleanRuntime,
      new LoadedCohortMigrationOperations(cleanRuntime)
    ).loadFromAuthority(readPersistedStateJson())
    expect(cleanRuntime.load.needsSave).toBe(false)
    expect(cleanLoaded.settings.theme).toBe('system')
    expect(cleanLoaded.settings.editorMinimapEnabled).toBe(true)
    expect(cleanLoaded.settings.terminalFontFamily).toBe('JetBrains Mono')
    expect(Reflect.get(cleanLoaded.settings, 'futureTopLevelPref')).toEqual({ v: 2 })
    expect(Reflect.get(cleanLoaded.settings.notifications, 'futureNotifFlag')).toBe(true)
    expect(Reflect.get(cleanLoaded.settings.unifiedSidebarView ?? {}, 'futureViewOpt')).toBe(1)
    expect(Reflect.get(cleanLoaded.settings.threadRowDisplay ?? {}, 'futureCol')).toBe(true)
    expect(cleanLoaded.settings.automaticAccountSwitchingByProvider).toEqual({
      codex: false,
      future: false
    })
    expect(cleanLoaded.settings.customAcpAgents).toEqual([
      { id: 'myagent', name: 'My Agent', command: 'test', args: [], future: true }
    ])
  })

  it('salvages valid map siblings when one entry is damaged and reloads cleanly', async () => {
    seedDamagedSqliteProfile({})
    const seedStore = createStore()
    await seedStore.flushPendingOrThrowAsync()
    await closeTestStores()

    const settled = JSON.parse(readPersistedStateJson())
    Object.assign(settled.settings, {
      nativeChatSessionOptions: { claude: { model: 'a' }, codex: { model: 42 } },
      keybindings: { good: ['ctrl+z'], bad: 42 },
      providerAccountOrder: { claude: ['a'], codex: 123 }
    })
    writePersistedStateJson(dataFile(), JSON.stringify(settled))

    const probeRuntime = new StoreRuntimeState({ dataFile: dataFile() })
    const probed = new LoadedStateParsingOperations(
      probeRuntime,
      new LoadedCohortMigrationOperations(probeRuntime)
    ).loadFromAuthority(readPersistedStateJson())
    expect(probeRuntime.load.needsSave).toBe(true)
    expect(probed.settings.nativeChatSessionOptions).toEqual({ claude: { model: 'a' } })
    expect(probed.settings.keybindings).toEqual({ good: ['ctrl+z'] })
    expect(probed.settings.providerAccountOrder).toEqual({ claude: ['a'] })

    const repairedStore = createStore()
    await repairedStore.flushPendingOrThrowAsync()
    await closeTestStores()

    const cleanRuntime = new StoreRuntimeState({ dataFile: dataFile() })
    const cleanLoaded = new LoadedStateParsingOperations(
      cleanRuntime,
      new LoadedCohortMigrationOperations(cleanRuntime)
    ).loadFromAuthority(readPersistedStateJson())
    expect(cleanRuntime.load.needsSave).toBe(false)
    expect(cleanLoaded.settings.nativeChatSessionOptions).toEqual({ claude: { model: 'a' } })
    expect(cleanLoaded.settings.keybindings).toEqual({ good: ['ctrl+z'] })
    expect(cleanLoaded.settings.providerAccountOrder).toEqual({ claude: ['a'] })
  })
})
