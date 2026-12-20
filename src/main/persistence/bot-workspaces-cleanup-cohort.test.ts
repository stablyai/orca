import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installFakeAppEnvironment } from '../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { profileStateDatabaseFile } from '../../shared/orca-profiles/profile-state-storage-paths'
import { getOrcaProfileDataFile } from '../orca-profiles/profile-storage-paths'
import { initializeNewOrcaProfileState } from '../orca-profiles/storage/new-profile-state'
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
  unchanged: { enabled: true, afterDays: 4 },
  inactive: { enabled: true, afterDays: 14, action: 'delete' },
  automationRuns: { enabled: true },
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

function resetTestDir(): void {
  rmSync(testState.dir, { recursive: true, force: true })
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-bot-cleanup-cohort-'))
  installFakeAppEnvironment({ getPath: () => testState.dir })
}

describe('bot workspaces cleanup existing-profile cohort', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-bot-cleanup-cohort-'))
    installFakeAppEnvironment({ getPath: () => testState.dir })
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('keeps botWorkspaces cleanup off on pre-rule JSON and SQLite profiles and does not schedule bot cleanup', async () => {
    const repo = makeRepo({ id: 'repo-legacy-cleanup', path: '/tmp/repo-legacy-cleanup' })
    for (const write of [
      () => writeDataFile({ ...legacyProfile({ theme: 'dark' }), repos: [repo] }),
      () =>
        writePersistedStateJson(
          dataFile(),
          JSON.stringify({ ...legacyProfile({ theme: 'dark' }), repos: [repo] })
        )
    ]) {
      resetTestDir()
      write()

      const store = createStore()
      expect(store.getSettings().workspaceCleanupPolicy?.botWorkspaces.enabled).toBe(false)
      expect(listEnabledWorkspaceCleanupRules(store).size).toBe(0)
      await store.flushAsync()
      await closeTestStores()

      expect(readPersistedState().settings.workspaceCleanupPolicy?.botWorkspaces.enabled).toBe(
        false
      )
      const reopened = createStore()
      expect(reopened.getSettings().workspaceCleanupPolicy?.botWorkspaces.enabled).toBe(false)
      expect(listEnabledWorkspaceCleanupRules(reopened).size).toBe(0)
      await reopened.flushAsync()
      await closeTestStores()
      expect(createStore().getSettings().workspaceCleanupPolicy?.botWorkspaces.enabled).toBe(false)
      await closeTestStores()
    }
  })

  it('keeps botWorkspaces off for older 5-rule global and custom repo policies while preserving explicit choices and modes', async () => {
    const customLegacyRepo = {
      ...makeRepo({ id: 'repo-custom-legacy', path: '/tmp/repo-custom-legacy' }),
      workspaceCleanupPolicy: { mode: 'custom', rules: legacyFiveRules }
    }
    const customOptInRepo = makeRepo({
      id: 'repo-custom-on',
      path: '/tmp/repo-custom-on',
      workspaceCleanupPolicy: {
        mode: 'custom',
        rules: { ...legacyFiveRules, botWorkspaces: { enabled: true } }
      }
    })
    const customOptOutRepo = makeRepo({
      id: 'repo-custom-off',
      path: '/tmp/repo-custom-off',
      workspaceCleanupPolicy: {
        mode: 'custom',
        rules: { ...legacyFiveRules, botWorkspaces: { enabled: false } }
      }
    })
    const offRepo = makeRepo({
      id: 'repo-off',
      path: '/tmp/repo-off',
      workspaceCleanupPolicy: { mode: 'off' }
    })
    const inheritRepo = makeRepo({ id: 'repo-inherit', path: '/tmp/repo-inherit' })

    writePersistedStateJson(
      dataFile(),
      JSON.stringify({
        ...legacyProfile({ workspaceCleanupPolicy: legacyFiveRules }),
        repos: [customLegacyRepo, customOptInRepo, customOptOutRepo, offRepo, inheritRepo]
      })
    )

    const store = createStore()
    expect(store.getSettings().workspaceCleanupPolicy).toEqual({
      ...legacyFiveRules,
      botWorkspaces: { enabled: false }
    })
    expect(store.getRepo('repo-custom-legacy')?.workspaceCleanupPolicy).toEqual({
      mode: 'custom',
      rules: { ...legacyFiveRules, botWorkspaces: { enabled: false } }
    })
    expect(store.getRepo('repo-custom-on')?.workspaceCleanupPolicy).toEqual({
      mode: 'custom',
      rules: { ...legacyFiveRules, botWorkspaces: { enabled: true } }
    })
    expect(store.getRepo('repo-custom-off')?.workspaceCleanupPolicy).toEqual({
      mode: 'custom',
      rules: { ...legacyFiveRules, botWorkspaces: { enabled: false } }
    })
    expect(store.getRepo('repo-off')?.workspaceCleanupPolicy).toEqual({ mode: 'off' })
    expect(store.getRepo('repo-inherit')?.workspaceCleanupPolicy).toBeUndefined()

    // Opting in and later opting back out both persist across restart.
    store.updateSettings({
      workspaceCleanupPolicy: {
        ...store.getSettings().workspaceCleanupPolicy!,
        botWorkspaces: { enabled: true }
      }
    })
    await store.flushAsync()
    await closeTestStores()

    const optedIn = createStore()
    expect(optedIn.getSettings().workspaceCleanupPolicy?.botWorkspaces.enabled).toBe(true)
    optedIn.updateSettings({
      workspaceCleanupPolicy: {
        ...optedIn.getSettings().workspaceCleanupPolicy!,
        botWorkspaces: { enabled: false }
      }
    })
    await optedIn.flushAsync()
    await closeTestStores()
    expect(createStore().getSettings().workspaceCleanupPolicy?.botWorkspaces.enabled).toBe(false)
    await closeTestStores()

    // Global already opted in, while custom repos lack botWorkspaces or have a non-boolean enabled.
    resetTestDir()
    const customInvalidRepo = {
      ...makeRepo({ id: 'repo-custom-invalid', path: '/tmp/repo-custom-invalid' }),
      workspaceCleanupPolicy: {
        mode: 'custom',
        rules: { ...legacyFiveRules, botWorkspaces: { enabled: 'yes' } }
      }
    }
    writePersistedStateJson(
      dataFile(),
      JSON.stringify({
        ...legacyProfile({
          workspaceCleanupPolicy: { ...legacyFiveRules, botWorkspaces: { enabled: true } }
        }),
        repos: [customLegacyRepo, customInvalidRepo]
      })
    )
    const mixed = createStore()
    expect(mixed.getSettings().workspaceCleanupPolicy?.botWorkspaces.enabled).toBe(true)
    expect(mixed.getRepo('repo-custom-legacy')?.workspaceCleanupPolicy).toEqual({
      mode: 'custom',
      rules: { ...legacyFiveRules, botWorkspaces: { enabled: false } }
    })
    expect(mixed.getRepo('repo-custom-invalid')?.workspaceCleanupPolicy).toEqual({
      mode: 'custom',
      rules: { ...legacyFiveRules, botWorkspaces: { enabled: false } }
    })
    await closeTestStores()

    // Non-boolean global botWorkspaces.enabled counts as missing choice -> off.
    resetTestDir()
    writeDataFile(
      legacyProfile({
        workspaceCleanupPolicy: { ...legacyFiveRules, botWorkspaces: { enabled: 'yes' } }
      })
    )
    expect(createStore().getSettings().workspaceCleanupPolicy?.botWorkspaces.enabled).toBe(false)
  })

  it('starts fresh, pre-created, and telemetry-only profiles with botWorkspaces on, and treats telemetry with extra root data as existing', async () => {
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

    resetTestDir()
    await initializeNewOrcaProfileState('persistence-test', undefined, testState.dir)
    const createdFile = getOrcaProfileDataFile('persistence-test', testState.dir)
    expect(
      createSqliteTestStore(Store, { dataFile: createdFile }).getSettings().workspaceCleanupPolicy
        ?.botWorkspaces.enabled
    ).toBe(true)
    await closeTestStores()

    resetTestDir()
    writeDataFile(telemetryOnlyProfile)
    expect(createStore().getSettings().workspaceCleanupPolicy?.botWorkspaces.enabled).toBe(true)
    await closeTestStores()

    resetTestDir()
    writeDataFile({ ...telemetryOnlyProfile, ui: { sidebarWidth: 300 } })
    expect(createStore().getSettings().workspaceCleanupPolicy?.botWorkspaces.enabled).toBe(false)
  })

  it('leaves workspaceCleanupPolicy unseeded on offline hook writes to existing profiles so load keeps botWorkspaces off', async () => {
    writePersistedStateJson(dataFile(), JSON.stringify(legacyProfile({ theme: 'dark' })))
    updateAgentHookSettingsInProfileState(offlineLocation(), true)
    expect(Object.hasOwn(readPersistedState().settings, 'workspaceCleanupPolicy')).toBe(false)
    expect(createStore().getSettings().workspaceCleanupPolicy?.botWorkspaces.enabled).toBe(false)
    await closeTestStores()

    resetTestDir()
    writeDataFile(telemetryOnlyProfile)
    updateAgentHookSettingsFromProfileState(offlineLocation(), true)
    expect(createStore().getSettings().workspaceCleanupPolicy?.botWorkspaces.enabled).toBe(true)
  })
})
