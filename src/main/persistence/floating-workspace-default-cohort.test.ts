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
  writePersistedStateJson
} from './persistence-test-harness'
import { profileStateDatabaseFile } from '../../shared/orca-profiles/profile-state-storage-paths'
import { updateAgentHookSettingsFromProfileState } from './profile-state/offline-access/profile-state-offline-settings'
import { openProfileStateDatabase } from './profile-state/database/profile-state-database'
import { ProfileStateRevisionConflictError } from './profile-state/documents/profile-state-document-validation'
import { newProfileSeededState } from './loading-store/profile-loading/new-profile-cohort-seeds'
import type * as DomainReader from './profile-state/documents/profile-state-domain-reader'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const race = vi.hoisted(() => {
  const hook: { afterOfflineRead: (() => void) | null } = { afterOfflineRead: null }
  return hook
})

// Lets a test commit the startup's first save between the offline writer's read and its write.
vi.mock('./profile-state/documents/profile-state-domain-reader', async (importActual) => {
  const actual = await importActual<typeof DomainReader>()
  return {
    ...actual,
    readProfileStateDomainsWithRevisionFromDatabase: (
      ...args: Parameters<typeof actual.readProfileStateDomainsWithRevisionFromDatabase>
    ) => {
      const result = actual.readProfileStateDomainsWithRevisionFromDatabase(...args)
      const interleave = race.afterOfflineRead
      race.afterOfflineRead = null
      interleave?.()
      return result
    }
  }
})

const offlineLocation = () => ({
  dataFile: dataFile(),
  databaseFile: profileStateDatabaseFile(testState.dir),
  profileId: 'persistence-test'
})

describe('floating workspace default cohort', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-floating-cohort-'))
    installFakeAppEnvironment({ getPath: () => testState.dir })
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('rejects an offline write that raced the first save, and its retry keeps the new cohort', async () => {
    openProfileStateDatabase(profileStateDatabaseFile(testState.dir), 'persistence-test').db.close()
    const winningAudience = { version: 1, membership: 'eligible', basis: 'chat-ui-on' }
    // The startup's first save commits through its own connection after the writer saw revision 0.
    race.afterOfflineRead = () =>
      writePersistedStateJson(
        dataFile(),
        JSON.stringify({
          ...newProfileSeededState(),
          chatUiLaunchTipAudience: winningAudience,
          settings: { ...newProfileSeededState().settings, theme: 'light' }
        })
      )
    expect(() => updateAgentHookSettingsFromProfileState(offlineLocation(), true)).toThrow(
      ProfileStateRevisionConflictError
    )
    expect(readPersistedState().chatUiLaunchTipAudience).toEqual(winningAudience)
    updateAgentHookSettingsFromProfileState(offlineLocation(), true)
    expect(readPersistedState().chatUiLaunchTipAudience).toEqual(winningAudience)
    const store = createStore()
    expect(store.parts.preferences.getChatUiLaunchTipVariant()).toBe('chat-ui-on')
    const settings = store.getSettings()
    expect(settings.floatingWorkspaceInSettings).toBe(false)
    expect(settings.floatingTerminalEnabled).toBe(false)
    expect(settings.theme).toBe('light')
    expect(settings.agentStatusHooksEnabled).toBe(true)
  })
})
