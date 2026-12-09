import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { installFakeAppEnvironment } from '../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  closeTestStores,
  createSqliteTestStore,
  createStore,
  dataFile,
  readPersistedState,
  testState,
  writeDataFile,
  writePersistedStateJson
} from './persistence-test-harness'
import { profileStateDatabaseFile } from '../../shared/orca-profiles/profile-state-storage-paths'
import {
  updateAgentHookSettingsFromProfileState,
  updateAgentHookSettingsInProfileState
} from './profile-state/offline-access/profile-state-offline-settings'
import { initializeNewOrcaProfileState } from '../orca-profiles/storage/new-profile-state'
import {
  getOrcaProfileDataFile,
  getOrcaProfileStateDatabaseFile
} from '../orca-profiles/profile-storage-paths'
import { openProfileStateDatabase } from './profile-state/database/profile-state-database'
import { readProfileProjectTransferState } from '../orca-profiles/project-transfer/profile-project-domain-state'
import { Store } from './loading-store/store'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

describe('workspace cleanup default cohorts', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-cleanup-cohorts-'))
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  const legacyProfile = (settings: Record<string, unknown>) => ({
    schemaVersion: 1,
    repos: [
      { id: 'repo-1', path: '/tmp/repo-1', displayName: 'repo-1', badgeColor: '#000', addedAt: 1 }
    ],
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

  const resetDir = () => {
    rmSync(testState.dir, { recursive: true, force: true })
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-cleanup-cohorts-'))
  }

  it('defaults keepWhen to uncommitted only for new profiles while defaulting inactive action to delete', async () => {
    // 1. Fresh profile via Store first load
    const fresh = createStore()
    expect(fresh.getSettings().workspaceCleanupPolicy).toMatchObject({
      inactive: { enabled: false, afterDays: 30, action: 'delete' },
      keepWhen: 'uncommitted'
    })
    await fresh.flushAsync()
    await closeTestStores()

    // Persists across restart and preserves opting back into keeping ignored files
    const reopened = createStore()
    expect(reopened.getSettings().workspaceCleanupPolicy?.keepWhen).toBe('uncommitted')
    reopened.updateSettings({
      workspaceCleanupPolicy: {
        ...reopened.getSettings().workspaceCleanupPolicy!,
        keepWhen: 'any-local-files'
      }
    })
    await reopened.flushAsync()
    await closeTestStores()
    expect(createStore().getSettings().workspaceCleanupPolicy?.keepWhen).toBe('any-local-files')
    await closeTestStores()

    // 2. Profile created via initializeNewOrcaProfileState before first load
    resetDir()
    installFakeAppEnvironment({ getPath: () => testState.dir })
    initializeNewOrcaProfileState('persistence-test', undefined, testState.dir)
    const createdFile = getOrcaProfileDataFile('persistence-test', testState.dir)
    expect(readPersistedState(createdFile).settings.workspaceCleanupPolicy).toMatchObject({
      inactive: { enabled: false, afterDays: 30, action: 'delete' },
      keepWhen: 'uncommitted'
    })
    const loadedNew = createSqliteTestStore(Store, { dataFile: createdFile })
    expect(loadedNew.getSettings().workspaceCleanupPolicy?.keepWhen).toBe('uncommitted')
    await closeTestStores()

    // 3. Telemetry-only secondary profile (direct load and after offline hooks write)
    resetDir()
    writeDataFile(telemetryOnlyProfile)
    expect(createStore().getSettings().workspaceCleanupPolicy).toMatchObject({
      inactive: { enabled: false, afterDays: 30, action: 'delete' },
      keepWhen: 'uncommitted'
    })
    await closeTestStores()

    resetDir()
    writeDataFile(telemetryOnlyProfile)
    updateAgentHookSettingsFromProfileState(offlineLocation(), false)
    expect(createStore().getSettings().workspaceCleanupPolicy?.keepWhen).toBe('uncommitted')

    // 4. Empty revision-zero SQLite profile read as a project-transfer target
    resetDir()
    const emptyDbFile = getOrcaProfileStateDatabaseFile('empty-target', testState.dir)
    mkdirSync(dirname(emptyDbFile), { recursive: true })
    openProfileStateDatabase(emptyDbFile, 'empty-target').db.close()
    expect(
      readProfileProjectTransferState('empty-target', testState.dir).state.settings
        .workspaceCleanupPolicy
    ).toMatchObject({
      inactive: { enabled: false, afterDays: 30, action: 'delete' },
      keepWhen: 'uncommitted'
    })
  })

  it('preserves any-local-files and explicit archive action for existing profiles across upgrade and offline writes', async () => {
    // 1. Existing realistic profile with NO saved workspaceCleanupPolicy
    writeDataFile(legacyProfile({ theme: 'dark' }))
    const existingMissing = createStore()
    expect(existingMissing.getSettings().workspaceCleanupPolicy).toMatchObject({
      inactive: { enabled: false, afterDays: 30, action: 'delete' },
      keepWhen: 'any-local-files'
    })
    await existingMissing.flushAsync()
    await closeTestStores()
    expect(createStore().getSettings().workspaceCleanupPolicy?.keepWhen).toBe('any-local-files')
    await closeTestStores()

    // 2. Existing profile without workspaceCleanupPolicy stays any-local-files after an offline write
    resetDir()
    writePersistedStateJson(dataFile(), JSON.stringify(legacyProfile({ theme: 'dark' })))
    updateAgentHookSettingsInProfileState(offlineLocation(), true)
    expect(Object.hasOwn(readPersistedState().settings, 'workspaceCleanupPolicy')).toBe(false)
    expect(createStore().getSettings().workspaceCleanupPolicy).toMatchObject({
      inactive: { enabled: false, afterDays: 30, action: 'delete' },
      keepWhen: 'any-local-files'
    })
    await closeTestStores()

    // 3. Existing profile with partial workspaceCleanupPolicy (missing keepWhen) keeps any-local-files
    resetDir()
    writeDataFile(
      legacyProfile({
        workspaceCleanupPolicy: {
          merged: { enabled: true }
        }
      })
    )
    expect(createStore().getSettings().workspaceCleanupPolicy).toMatchObject({
      merged: { enabled: true },
      inactive: { enabled: false, afterDays: 30, action: 'delete' },
      keepWhen: 'any-local-files'
    })
    await closeTestStores()

    // 4. Existing profile with explicit saved any-local-files and explicit saved inactive.action = archive
    resetDir()
    writeDataFile(
      legacyProfile({
        workspaceCleanupPolicy: {
          botWorkspaces: { enabled: true },
          merged: { enabled: false },
          unchanged: { enabled: false, afterDays: 1 },
          inactive: { enabled: true, afterDays: 14, action: 'archive' },
          automationRuns: { enabled: false },
          orchestrationWorkers: { enabled: false },
          keepWhen: 'any-local-files'
        }
      })
    )
    const existingArchive = createStore()
    expect(existingArchive.getSettings().workspaceCleanupPolicy).toMatchObject({
      inactive: { enabled: true, afterDays: 14, action: 'archive' },
      keepWhen: 'any-local-files'
    })
    await existingArchive.flushAsync()
    await closeTestStores()
    expect(createStore().getSettings().workspaceCleanupPolicy?.inactive.action).toBe('archive')
    await closeTestStores()

    // 5. Existing profile with explicit saved uncommitted keeps uncommitted
    resetDir()
    writeDataFile(
      legacyProfile({
        workspaceCleanupPolicy: {
          keepWhen: 'uncommitted'
        }
      })
    )
    expect(createStore().getSettings().workspaceCleanupPolicy?.keepWhen).toBe('uncommitted')
  })
})
