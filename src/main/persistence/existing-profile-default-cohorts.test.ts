import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installFakeAppEnvironment } from '../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  closeTestStores,
  createStore,
  dataFile,
  makeRepo,
  readPersistedState,
  testState,
  writeDataFile,
  writePersistedStateJson
} from './persistence-test-harness'
import { Store } from './loading-store/store'
import { profileStateDatabaseFile } from '../../shared/orca-profiles/profile-state-storage-paths'
import {
  openProfileStateDatabase,
  openProfileStateDatabaseReadOnly
} from './profile-state/database/profile-state-database'
import { readProfileStateSnapshot } from './profile-state/documents/profile-state-documents'
import { ProfileStateSqliteAuthority } from './profile-state/profile-state-sqlite-authority'
import {
  updateAgentHookSettingsFromProfileState,
  updateAgentHookSettingsInProfileState
} from './profile-state/offline-access/profile-state-offline-settings'
import { initializeNewOrcaProfileState } from '../orca-profiles/storage/new-profile-state'
import {
  getOrcaProfileDataFile,
  getOrcaProfileStateDatabaseFile
} from '../orca-profiles/profile-storage-paths'
import {
  createLocalOrcaProfile,
  ensureActiveOrcaProfile
} from '../orca-profiles/profile-index-store'
import { transferOrcaProfileProject } from '../orca-profiles/project-transfer/profile-project-transfer'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

describe('existing-profile default cohorts', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-default-cohorts-'))
    installFakeAppEnvironment({ getPath: () => testState.dir })
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  const legacyProfile = (settings: Record<string, unknown>) => ({
    schemaVersion: 1,
    repos: [],
    worktreeMeta: {},
    settings,
    ui: {},
    githubCache: { pr: {}, issue: {} },
    workspaceSession: {}
  })

  it('deletes Orca chats with their workspace only for new profiles or an earlier opt-in', async () => {
    expect(createStore().getSettings().deleteOrcaChatsWithWorkspace).toBe(true)
    await closeTestStores()

    await initializeNewOrcaProfileState('created', undefined, testState.dir)
    expect(
      readPersistedState(getOrcaProfileDataFile('created', testState.dir), 'created').settings
        .deleteOrcaChatsWithWorkspace
    ).toBe(true)

    writeDataFile(legacyProfile({ theme: 'dark' }))
    const existing = createStore()
    expect(existing.getSettings().deleteOrcaChatsWithWorkspace).toBe(false)
    await existing.flushAsync()
    await closeTestStores()
    expect(createStore().getSettings().deleteOrcaChatsWithWorkspace).toBe(false)
    await closeTestStores()

    writeDataFile(legacyProfile({ deleteChatHistoryWithWorkspace: true }))
    const optedIn = createStore().getSettings()
    expect(optedIn.deleteOrcaChatsWithWorkspace).toBe(true)
    expect(optedIn.deleteAgentTranscriptsWithWorkspace).toBe(true)
  })
  const offlineLocation = () => ({
    dataFile: dataFile(),
    databaseFile: profileStateDatabaseFile(testState.dir),
    profileId: 'persistence-test'
  })

  it.each([
    ['direct', updateAgentHookSettingsInProfileState],
    ['maintenance', updateAgentHookSettingsFromProfileState]
  ] as const)(
    'changes only the hooks setting of a saved Classic profile through the %s entry despite a corrupt unrelated domain',
    (_, update) => {
      const saved = {
        experimentalNewWorktreeCardStyle: false,
        theme: 'dark',
        agentStatusHooksEnabled: true,
        agentCmdOverrides: { claude: 'my-claude' },
        disabledTuiAgents: ['gemini']
      }
      writePersistedStateJson(
        dataFile(),
        JSON.stringify({
          ...legacyProfile(saved),
          ui: { worktreeCardsIntroNoticeSeen: true, worktreeCardsUpdateNoticeSeen: false }
        })
      )
      const location = offlineLocation()
      const storedRows = () => {
        const { db } = openProfileStateDatabase(location.databaseFile, location.profileId)
        try {
          return db
            .prepare('SELECT * FROM profile_state_documents ORDER BY domain')
            .all()
            .map((row) => ({ ...row }))
        } finally {
          db.close()
        }
      }
      const { db } = openProfileStateDatabase(location.databaseFile, location.profileId)
      try {
        db.prepare('UPDATE profile_state_documents SET payload = ? WHERE domain = ?').run(
          '{"pr":',
          'githubCache'
        )
      } finally {
        db.close()
      }
      // A whole-profile read rejects the row, so the update must not read it.
      expect(() => readPersistedState()).toThrow(/githubCache/)
      const before = storedRows()

      expect(update(location, false)).toEqual({
        settingsPath: location.databaseFile,
        settings: {
          agentCmdOverrides: { claude: 'my-claude' },
          disabledTuiAgents: ['gemini']
        }
      })

      const after = storedRows()
      const otherRows = (rows: typeof before) => rows.filter((row) => row.domain !== 'settings')
      expect(otherRows(after)).toEqual(otherRows(before))
      const settingsRow = after.find((row) => row.domain === 'settings')
      const settings = JSON.parse(String(settingsRow?.payload))
      expect(settings).toMatchObject({ ...saved, agentStatusHooksEnabled: false })
      expect(settings).not.toHaveProperty('telemetry')
    }
  )

  it('migrates legacy All and Unread profiles to unread once, preserves later explicit All across reloads, and leaves unrelated status filter intact', async () => {
    const readRevision = () => {
      const { db } = openProfileStateDatabaseReadOnly(
        profileStateDatabaseFile(testState.dir),
        'persistence-test'
      )
      try {
        return readProfileStateSnapshot(db).revision
      } finally {
        db.close()
      }
    }

    for (const initialFilter of ['all', 'unread'] as const) {
      // Build a fully normalized profile first so only _agentsReadFilterDefaultedToUnread is absent.
      const baseline = createStore()
      baseline.updateUI({ activityInboxStatusFilter: 'attention' })
      await baseline.flushAsync()
      await closeTestStores()

      const normalized = readPersistedState()
      const { _agentsReadFilterDefaultedToUnread: _omitted, ...uiWithoutStamp } = normalized.ui
      void _omitted
      writeDataFile({
        ...normalized,
        ui: {
          ...uiWithoutStamp,
          agentsReadFilter: initialFilter
        }
      })
      const revisionBeforeMigration = readRevision()

      const firstLoad = createStore()
      expect(firstLoad.getUI().agentsReadFilter).toBe('unread')
      expect(firstLoad.getUI()._agentsReadFilterDefaultedToUnread).toBe(true)
      expect(firstLoad.getUI().activityInboxStatusFilter).toBe('attention')
      await firstLoad.flushAsync()
      await closeTestStores()

      // Missing _agentsReadFilterDefaultedToUnread alone triggers one coalesced save even for initialFilter='unread'.
      const revisionAfterMigration = readRevision()
      expect(revisionAfterMigration).toBeGreaterThan(revisionBeforeMigration)
      expect(readPersistedState().ui).toMatchObject({
        agentsReadFilter: 'unread',
        _agentsReadFilterDefaultedToUnread: true,
        activityInboxStatusFilter: 'attention'
      })

      // A clean reload after migration does not rewrite the profile again.
      const steadyReload = createStore()
      expect(steadyReload.getUI().agentsReadFilter).toBe('unread')
      expect(steadyReload.getUI()._agentsReadFilterDefaultedToUnread).toBe(true)
      await steadyReload.flushAsync()
      await closeTestStores()
      expect(readRevision()).toBe(revisionAfterMigration)

      const chooseAll = createStore()
      chooseAll.updateUI({ agentsReadFilter: 'all' })
      await chooseAll.flushAsync()
      await closeTestStores()
      const revisionAfterExplicitAll = readRevision()
      expect(revisionAfterExplicitAll).toBeGreaterThan(revisionAfterMigration)

      const reloadOne = createStore()
      expect(reloadOne.getUI().agentsReadFilter).toBe('all')
      expect(reloadOne.getUI()._agentsReadFilterDefaultedToUnread).toBe(true)
      expect(reloadOne.getUI().activityInboxStatusFilter).toBe('attention')
      await reloadOne.flushAsync()
      await closeTestStores()
      expect(readRevision()).toBe(revisionAfterExplicitAll)

      const reloadTwo = createStore()
      expect(reloadTwo.getUI().agentsReadFilter).toBe('all')
      expect(reloadTwo.getUI()._agentsReadFilterDefaultedToUnread).toBe(true)
      expect(reloadTwo.getUI().activityInboxStatusFilter).toBe('attention')
      await reloadTwo.flushAsync()
      await closeTestStores()
      expect(readRevision()).toBe(revisionAfterExplicitAll)
    }
  })

  it('restores Qoder status-bar choices stripped by an older host while keeping intentional hide and format clear', async () => {
    const shown = createStore()
    const shownItems = shown.getUI().statusBarItems
    expect(shownItems).toContain('qoder')
    shown.updateUI({
      statusBarItems: shownItems,
      statusBarUsageFormat: { template: '', byProvider: { qoder: '{used}/{total}' } }
    })
    await shown.flushAsync()
    await closeTestStores()

    const savedShown = readPersistedState()
    expect(savedShown.ui).toMatchObject({
      _qoderStatusBarItemPreference: true,
      _qoderStatusBarUsageFormatBackup: '{used}/{total}'
    })
    expect(savedShown.ui.statusBarUsageFormat?.byProvider?.qoder).toBe('{used}/{total}')

    // Older hosts preserve unknown profile fields but strip qoder from statusBarItems and statusBarUsageFormat.
    writeDataFile({
      ...savedShown,
      ui: {
        ...savedShown.ui,
        statusBarItems: savedShown.ui.statusBarItems.filter((item) => item !== 'qoder'),
        statusBarUsageFormat: { template: 'old' }
      }
    })

    const restored = createStore()
    expect(restored.getUI().statusBarItems).toContain('qoder')
    expect(restored.getUI().statusBarUsageFormat).toEqual({
      template: 'old',
      byProvider: { qoder: '{used}/{total}' }
    })
    await restored.flushAsync()
    await closeTestStores()
    expect(readPersistedState().ui.statusBarUsageFormat?.byProvider?.qoder).toBe('{used}/{total}')

    const olderClient = createStore()
    olderClient.updateUI(
      {
        statusBarItems: olderClient.getUI().statusBarItems.filter((item) => item !== 'qoder'),
        statusBarUsageFormat: { template: 'older-client' }
      },
      { clientSupportsQoderStatusBarChoice: false }
    )
    await olderClient.flushAsync()
    await closeTestStores()
    const savedAfterOlderClient = readPersistedState()
    expect(savedAfterOlderClient.ui.statusBarItems).toContain('qoder')
    expect(savedAfterOlderClient.ui.statusBarUsageFormat).toEqual({
      template: 'older-client',
      byProvider: { qoder: '{used}/{total}' }
    })
    expect(savedAfterOlderClient.ui._qoderStatusBarItemPreference).toBe(true)
    expect(savedAfterOlderClient.ui._qoderStatusBarUsageFormatBackup).toBe('{used}/{total}')

    const hidden = createStore()
    hidden.updateUI({
      statusBarItems: hidden.getUI().statusBarItems.filter((item) => item !== 'qoder'),
      statusBarUsageFormat: { template: '' }
    })
    await hidden.flushAsync()
    await closeTestStores()

    const savedHidden = readPersistedState()
    expect(savedHidden.ui._qoderStatusBarItemPreference).toBe(false)
    expect(savedHidden.ui._qoderStatusBarUsageFormatBackup).toBeUndefined()
    writeDataFile({
      ...savedHidden,
      ui: {
        ...savedHidden.ui,
        statusBarItems: savedHidden.ui.statusBarItems.filter((item) => item !== 'qoder'),
        statusBarUsageFormat: { template: '' }
      }
    })
    const stillHidden = createStore()
    expect(stillHidden.getUI().statusBarItems).not.toContain('qoder')
    expect(stillHidden.getUI().statusBarUsageFormat?.byProvider?.qoder).toBeUndefined()
    await stillHidden.flushAsync()
    await closeTestStores()
    const reloadedHidden = createStore()
    expect(reloadedHidden.getUI().statusBarItems).not.toContain('qoder')
    expect(reloadedHidden.getUI().statusBarUsageFormat?.byProvider?.qoder).toBeUndefined()
    await reloadedHidden.flushAsync()
  })

  it('defaults fresh, telemetry-only, and invalid agentsReadFilter controls to unread and persists explicit All', async () => {
    const fresh = createStore()
    expect(fresh.getUI().agentsReadFilter).toBe('unread')
    expect(fresh.getUI()._agentsReadFilterDefaultedToUnread).toBe(true)
    fresh.updateUI({ agentsReadFilter: 'all' })
    await fresh.flushAsync()
    await closeTestStores()
    expect(createStore().getUI().agentsReadFilter).toBe('all')
    await closeTestStores()

    await initializeNewOrcaProfileState('created', undefined, testState.dir)
    expect(
      readPersistedState(getOrcaProfileDataFile('created', testState.dir), 'created').ui
    ).toMatchObject({
      agentsReadFilter: 'unread',
      _agentsReadFilterDefaultedToUnread: true
    })

    writeDataFile({ settings: { telemetry: { enabled: false } } })
    const telemetryOnly = createStore()
    expect(telemetryOnly.getUI().agentsReadFilter).toBe('unread')
    expect(telemetryOnly.getUI()._agentsReadFilterDefaultedToUnread).toBe(true)
    telemetryOnly.updateUI({ agentsReadFilter: 'all' })
    await telemetryOnly.flushAsync()
    await closeTestStores()
    expect(createStore().getUI().agentsReadFilter).toBe('all')
    await closeTestStores()

    writeDataFile({
      ...legacyProfile({ theme: 'dark' }),
      ui: {
        agentsReadFilter: 'bogus',
        _agentsReadFilterDefaultedToUnread: true
      }
    })
    expect(createStore().getUI().agentsReadFilter).toBe('unread')
  })

  it('does not stamp an inactive legacy SQLite target during full project transfer and isolates profiles on relaunch', async () => {
    const { profile: sourceProfile } = ensureActiveOrcaProfile(testState.dir)
    const target = await createLocalOrcaProfile({ name: 'Legacy Target' }, testState.dir)
    const sourceRepo = makeRepo({ id: 'repo-1', path: '/tmp/orca-transfer-source' })

    const seedProfileSqlite = (profileId: string, state: unknown) => {
      const authority = new ProfileStateSqliteAuthority(
        getOrcaProfileStateDatabaseFile(profileId, testState.dir),
        profileId
      )
      try {
        authority.writeSerializedState(Buffer.from(JSON.stringify(state)))
      } finally {
        authority.close()
      }
    }

    seedProfileSqlite(sourceProfile.id, {
      ...legacyProfile({ theme: 'dark' }),
      repos: [sourceRepo],
      ui: {
        agentsReadFilter: 'all',
        _agentsReadFilterDefaultedToUnread: true
      }
    })
    seedProfileSqlite(target.profile.id, {
      ...legacyProfile({ theme: 'dark' }),
      ui: {
        agentsReadFilter: 'all',
        activityInboxStatusFilter: 'attention'
      }
    })

    const transferResult = transferOrcaProfileProject(
      {
        mode: 'copy',
        sourceProfileId: sourceProfile.id,
        targetProfileId: target.profile.id,
        repoId: sourceRepo.id
      },
      testState.dir
    )
    expect(transferResult.status).toBe('transferred')

    const targetDataFile = getOrcaProfileDataFile(target.profile.id, testState.dir)
    const rawTargetAfterTransfer = readPersistedState(targetDataFile, target.profile.id)
    expect(rawTargetAfterTransfer.ui._agentsReadFilterDefaultedToUnread).not.toBe(true)
    expect(rawTargetAfterTransfer.ui.agentsReadFilter).toBe('all')

    class TestProfileAuthority extends ProfileStateSqliteAuthority {
      override scheduleBackup(): void {}
    }

    const openProfileStore = (profileId: string) =>
      new Store({
        dataFile: getOrcaProfileDataFile(profileId, testState.dir),
        profileStateAuthority: new TestProfileAuthority(
          getOrcaProfileStateDatabaseFile(profileId, testState.dir),
          profileId
        )
      })

    // First real load of the transferred target still runs its one-time migration to unread.
    const targetStore = openProfileStore(target.profile.id)
    try {
      expect(targetStore.getUI().agentsReadFilter).toBe('unread')
      expect(targetStore.getUI()._agentsReadFilterDefaultedToUnread).toBe(true)
      expect(targetStore.getUI().activityInboxStatusFilter).toBe('attention')
      await targetStore.flushAsync()
    } finally {
      await targetStore.freezeWritesAsync()
    }

    // Source profile keeps its own explicit All choice independently.
    const sourceStore = openProfileStore(sourceProfile.id)
    try {
      expect(sourceStore.getUI().agentsReadFilter).toBe('all')
      expect(sourceStore.getUI()._agentsReadFilterDefaultedToUnread).toBe(true)
    } finally {
      await sourceStore.freezeWritesAsync()
    }
  })
})
