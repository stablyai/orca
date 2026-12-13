import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installFakeAppEnvironment } from '../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { profileStateDatabaseFile } from '../../shared/orca-profiles/profile-state-storage-paths'
import { getOrcaProfileDataFile } from '../orca-profiles/profile-storage-paths'
import { initializeNewOrcaProfileState } from '../orca-profiles/storage/new-profile-state'
import { RuntimeClientSettingsController } from '../runtime/client/settings/runtime-client-settings'
import { listEnabledWorkspaceCleanupRules } from '../workspaces/cleanup/workspace-cleanup-enabled-rules'
import { Store } from './loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore,
  createStore,
  dataFile,
  makeRepo,
  readPersistedState,
  testState,
  writeDataFile,
  writePersistedStateJson
} from './persistence-test-harness'
import {
  updateAgentHookSettingsFromProfileState,
  updateAgentHookSettingsInProfileState
} from './profile-state/offline-access/profile-state-offline-settings'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const legacyFiveRules = {
  merged: { enabled: true },
  unchanged: { enabled: false, afterDays: 1 },
  inactive: { enabled: false, afterDays: 30, action: 'delete' },
  automationRuns: { enabled: false },
  orchestrationWorkers: { enabled: false },
  keepWhen: 'any-local-files'
} as const

const legacyProfile = (settings: Record<string, unknown>) => ({
  schemaVersion: 1,
  repos: [],
  worktreeMeta: {},
  settings,
  ui: {},
  githubCache: { pr: {}, issue: {} },
  workspaceSession: {}
})

const telemetryOnlyProfile = {
  settings: {
    telemetry: { optedIn: true, existedBeforeTelemetryRelease: false, installId: 'install-1' }
  }
}

const offlineLocation = () => ({
  dataFile: dataFile(),
  databaseFile: profileStateDatabaseFile(testState.dir),
  profileId: 'persistence-test'
})

describe('bot workspaces cleanup existing-profile cohort', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-bot-cleanup-cohort-'))
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('starts new, pre-created, and telemetry-only profiles with botWorkspaces on and keeps later opt-out', async () => {
    const fresh = createStore()
    expect(fresh.getSettings().workspaceCleanupPolicy?.botWorkspaces.enabled).toBe(true)
    await fresh.flushAsync()
    await closeTestStores()

    const freshReopened = createStore()
    expect(freshReopened.getSettings().workspaceCleanupPolicy?.botWorkspaces.enabled).toBe(true)
    freshReopened.updateSettings({
      workspaceCleanupPolicy: {
        ...freshReopened.getSettings().workspaceCleanupPolicy!,
        botWorkspaces: { enabled: false }
      }
    })
    await freshReopened.flushAsync()
    await closeTestStores()
    expect(createStore().getSettings().workspaceCleanupPolicy?.botWorkspaces.enabled).toBe(false)
    await closeTestStores()

    rmSync(testState.dir, { recursive: true, force: true })
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-bot-cleanup-cohort-'))
    installFakeAppEnvironment({ getPath: () => testState.dir })
    initializeNewOrcaProfileState('persistence-test', undefined, testState.dir)
    const createdFile = getOrcaProfileDataFile('persistence-test', testState.dir)
    expect(
      createSqliteTestStore(Store, { dataFile: createdFile }).getSettings().workspaceCleanupPolicy
        ?.botWorkspaces.enabled
    ).toBe(true)
    await closeTestStores()

    rmSync(testState.dir, { recursive: true, force: true })
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-bot-cleanup-cohort-'))
    writeDataFile(telemetryOnlyProfile)
    expect(createStore().getSettings().workspaceCleanupPolicy?.botWorkspaces.enabled).toBe(true)
  })

  it('keeps botWorkspaces off when loading a pre-rule settings file and does not schedule cleanup', async () => {
    const repo = makeRepo({ id: 'repo-legacy-global', path: '/tmp/repo-legacy-global' })
    writeDataFile({ ...legacyProfile({ theme: 'dark' }), repos: [repo] })

    const store = createStore()
    expect(store.getSettings().workspaceCleanupPolicy?.botWorkspaces.enabled).toBe(false)
    expect(
      new RuntimeClientSettingsController(store).get().workspaceCleanupPolicy.botWorkspaces.enabled
    ).toBe(false)
    expect(listEnabledWorkspaceCleanupRules(store).size).toBe(0)
    await store.flushAsync()
    await closeTestStores()

    expect(readPersistedState().settings.workspaceCleanupPolicy?.botWorkspaces.enabled).toBe(false)
    expect(createStore().getSettings().workspaceCleanupPolicy?.botWorkspaces.enabled).toBe(false)
  })

  it('keeps botWorkspaces off for 5-rule global and custom repo policies in SQLite and preserves explicit opt-in', async () => {
    const customLegacyRepo = {
      ...makeRepo({ id: 'repo-legacy-custom', path: '/tmp/repo-legacy-custom' }),
      workspaceCleanupPolicy: { mode: 'custom', rules: legacyFiveRules }
    }
    const customOptInRepo = makeRepo({
      id: 'repo-opt-in-custom',
      path: '/tmp/repo-opt-in-custom',
      workspaceCleanupPolicy: {
        mode: 'custom',
        rules: { ...legacyFiveRules, botWorkspaces: { enabled: true } }
      }
    })
    writePersistedStateJson(
      dataFile(),
      JSON.stringify({
        ...legacyProfile({ workspaceCleanupPolicy: legacyFiveRules }),
        repos: [customLegacyRepo, customOptInRepo]
      })
    )

    const store = createStore()
    expect(store.getSettings().workspaceCleanupPolicy).toMatchObject({
      ...legacyFiveRules,
      botWorkspaces: { enabled: false }
    })
    expect(store.getRepo('repo-legacy-custom')?.workspaceCleanupPolicy).toMatchObject({
      mode: 'custom',
      rules: { ...legacyFiveRules, botWorkspaces: { enabled: false } }
    })
    expect(store.getRepo('repo-opt-in-custom')?.workspaceCleanupPolicy).toMatchObject({
      mode: 'custom',
      rules: { ...legacyFiveRules, botWorkspaces: { enabled: true } }
    })
    await store.flushAsync()
    await closeTestStores()

    const reloaded = createStore()
    expect(reloaded.getSettings().workspaceCleanupPolicy?.botWorkspaces.enabled).toBe(false)
    expect(reloaded.getRepo('repo-legacy-custom')?.workspaceCleanupPolicy).toMatchObject({
      mode: 'custom',
      rules: { botWorkspaces: { enabled: false } }
    })
    // User opting in persists across restart.
    reloaded.updateSettings({
      workspaceCleanupPolicy: {
        ...reloaded.getSettings().workspaceCleanupPolicy!,
        botWorkspaces: { enabled: true }
      }
    })
    await reloaded.flushAsync()
    await closeTestStores()
    expect(createStore().getSettings().workspaceCleanupPolicy?.botWorkspaces.enabled).toBe(true)
    await closeTestStores()

    rmSync(testState.dir, { recursive: true, force: true })
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-bot-cleanup-cohort-'))
    writeDataFile(
      legacyProfile({
        workspaceCleanupPolicy: { ...legacyFiveRules, botWorkspaces: { enabled: true } }
      })
    )
    expect(createStore().getSettings().workspaceCleanupPolicy?.botWorkspaces.enabled).toBe(true)
  })

  it('keeps an existing profile off and a telemetry-only profile on through offline hook writes', async () => {
    writePersistedStateJson(dataFile(), JSON.stringify(legacyProfile({ theme: 'dark' })))
    updateAgentHookSettingsInProfileState(offlineLocation(), true)
    expect(Object.hasOwn(readPersistedState().settings, 'workspaceCleanupPolicy')).toBe(false)
    expect(createStore().getSettings().workspaceCleanupPolicy?.botWorkspaces.enabled).toBe(false)
    await closeTestStores()

    rmSync(testState.dir, { recursive: true, force: true })
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-bot-cleanup-cohort-'))
    writeDataFile(telemetryOnlyProfile)
    updateAgentHookSettingsFromProfileState(offlineLocation(), true)
    expect(createStore().getSettings().workspaceCleanupPolicy?.botWorkspaces.enabled).toBe(true)
  })
})
