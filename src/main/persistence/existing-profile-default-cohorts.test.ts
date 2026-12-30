import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installFakeAppEnvironment } from '../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  closeTestStores,
  createStore,
  dataFile,
  readPersistedState,
  testState,
  writeDataFile,
  writePersistedStateJson
} from './persistence-test-harness'
import { profileStateDatabaseFile } from '../../shared/orca-profiles/profile-state-storage-paths'
import { openProfileStateDatabase } from './profile-state/database/profile-state-database'
import {
  updateAgentHookSettingsFromProfileState,
  updateAgentHookSettingsInProfileState
} from './profile-state/offline-access/profile-state-offline-settings'
import { initializeNewOrcaProfileState } from '../orca-profiles/storage/new-profile-state'
import { getOrcaProfileDataFile } from '../orca-profiles/profile-storage-paths'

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
})
