import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nativeChatMarksNewMessages } from '../../shared/native-chat/settings/native-chat-appearance-settings'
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

  it('starts App rail and the sidebar Mobile item off for a new profile, across restart, and keeps an opt-in', async () => {
    const store = createStore()
    expect(store.getSettings().experimentalAppRail).toBe(false)
    expect(store.getSettings().showMobileButton).toBe(false)
    await store.flushAsync()
    await closeTestStores()

    const reopened = createStore()
    expect(reopened.getSettings().experimentalAppRail).toBe(false)
    expect(reopened.getSettings().showMobileButton).toBe(false)
    reopened.updateSettings({ experimentalAppRail: true, showMobileButton: true })
    await reopened.flushAsync()
    await closeTestStores()

    const afterOptIn = createStore()
    expect(afterOptIn.getSettings().experimentalAppRail).toBe(true)
    expect(afterOptIn.getSettings().showMobileButton).toBe(true)
  })

  it('defaults Activity Center off and keeps it coupled to App rail on settings updates', () => {
    const store = createStore()
    expect(store.getSettings().experimentalActivityCenter).toBe(false)

    store.updateSettings({ experimentalAppRail: false })
    store.updateSettings({ experimentalActivityCenter: true })
    expect(store.getSettings().experimentalActivityCenter).toBe(false)

    store.updateSettings({ experimentalAppRail: true, experimentalActivityCenter: true })
    expect(store.getSettings().experimentalAppRail).toBe(true)
    expect(store.getSettings().experimentalActivityCenter).toBe(true)

    store.updateSettings({ experimentalAppRail: false })
    expect(store.getSettings().experimentalAppRail).toBe(false)
    expect(store.getSettings().experimentalActivityCenter).toBe(false)
  })

  it('keeps App rail off for an existing profile without a choice, keeps explicit opt-in, and starts telemetry-only secondary profiles off', async () => {
    writeDataFile(legacyProfile({ theme: 'dark' }))
    const existing = createStore()
    expect(existing.getSettings().experimentalAppRail).toBe(false)
    await existing.flushAsync()
    await closeTestStores()
    expect(createStore().getSettings().experimentalAppRail).toBe(false)
    await closeTestStores()

    writeDataFile(legacyProfile({ experimentalAppRail: true }))
    expect(createStore().getSettings().experimentalAppRail).toBe(true)
    await closeTestStores()

    writeDataFile({
      settings: {
        telemetry: {
          optedIn: true,
          existedBeforeTelemetryRelease: true,
          installId: 'install-1'
        }
      }
    })
    expect(createStore().getSettings().experimentalAppRail).toBe(false)
  })

  it('keeps the sidebar Mobile item shown for an existing profile without a choice and keeps a saved choice', async () => {
    writeDataFile(legacyProfile({ theme: 'dark' }))
    const existing = createStore()
    expect(existing.getSettings().showMobileButton).toBe(true)
    await existing.flushAsync()
    await closeTestStores()
    expect(readPersistedState().settings.showMobileButton).toBe(true)
    expect(createStore().getSettings().showMobileButton).toBe(true)
    await closeTestStores()

    writeDataFile(legacyProfile({ showMobileButton: false }))
    expect(createStore().getSettings().showMobileButton).toBe(false)
    await closeTestStores()

    writeDataFile(legacyProfile({ showMobileButton: true }))
    expect(createStore().getSettings().showMobileButton).toBe(true)
    await closeTestStores()

    writeDataFile({
      settings: {
        telemetry: {
          optedIn: true,
          existedBeforeTelemetryRelease: true,
          installId: 'install-1'
        }
      }
    })
    expect(createStore().getSettings().showMobileButton).toBe(false)
  })

  it('deletes Orca chats with their workspace only for new profiles or an earlier opt-in', async () => {
    expect(createStore().getSettings().deleteOrcaChatsWithWorkspace).toBe(true)
    await closeTestStores()

    initializeNewOrcaProfileState('created', undefined, testState.dir)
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

  it('keeps the combined switch older builds read on only while both parts are on', async () => {
    const store = createStore()
    expect(store.getSettings().deleteAgentTranscriptsWithWorkspace).toBe(false)
    store.updateSettings({ deleteAgentTranscriptsWithWorkspace: true })
    expect(store.getSettings().deleteChatHistoryWithWorkspace).toBe(true)
    store.updateSettings({ deleteOrcaChatsWithWorkspace: false })
    expect(store.getSettings().deleteChatHistoryWithWorkspace).toBe(false)
    // An older client writes only the combined switch: it sets both parts.
    store.updateSettings({ deleteChatHistoryWithWorkspace: true })
    expect(store.getSettings().deleteOrcaChatsWithWorkspace).toBe(true)
    expect(store.getSettings().deleteAgentTranscriptsWithWorkspace).toBe(true)
    await closeTestStores()

    // An older build that turned the combined switch off in between decides both parts.
    writeDataFile(
      legacyProfile({
        deleteOrcaChatsWithWorkspace: true,
        deleteAgentTranscriptsWithWorkspace: true,
        deleteChatHistoryWithWorkspace: false
      })
    )
    const downgraded = createStore().getSettings()
    expect(downgraded.deleteOrcaChatsWithWorkspace).toBe(false)
    expect(downgraded.deleteAgentTranscriptsWithWorkspace).toBe(false)
  })

  it('marks new chat messages only for existing profiles without a choice', async () => {
    const fresh = createStore()
    expect(nativeChatMarksNewMessages(fresh.getSettings())).toBe(false)
    await fresh.flushAsync()
    await closeTestStores()
    expect(nativeChatMarksNewMessages(createStore().getSettings())).toBe(false)
    await closeTestStores()

    writeDataFile(legacyProfile({ theme: 'dark' }))
    const existing = createStore()
    expect(nativeChatMarksNewMessages(existing.getSettings())).toBe(true)
    await existing.flushAsync()
    await closeTestStores()
    expect(nativeChatMarksNewMessages(createStore().getSettings())).toBe(true)
    await closeTestStores()

    writeDataFile(legacyProfile({ nativeChatMarkNewMessages: false }))
    expect(nativeChatMarksNewMessages(createStore().getSettings())).toBe(false)
  })

  it('keeps New messages on for an existing profile after an offline write that spreads defaults', async () => {
    writePersistedStateJson(dataFile(), JSON.stringify(legacyProfile({ theme: 'dark' })))
    updateAgentHookSettingsInProfileState(
      {
        dataFile: dataFile(),
        databaseFile: profileStateDatabaseFile(testState.dir),
        profileId: 'persistence-test'
      },
      true
    )
    const settings = createStore().getSettings()
    expect(settings.agentStatusHooksEnabled).toBe(true)
    expect(nativeChatMarksNewMessages(settings)).toBe(true)
  })

  it('starts New messages off for profiles created before their first load', async () => {
    initializeNewOrcaProfileState('created', undefined, testState.dir)
    expect(
      readPersistedState(getOrcaProfileDataFile('created', testState.dir), 'created').settings
        .nativeChatMarkNewMessages
    ).toBe(false)

    updateAgentHookSettingsFromProfileState(
      {
        dataFile: dataFile(),
        databaseFile: profileStateDatabaseFile(testState.dir),
        profileId: 'persistence-test'
      },
      true
    )
    expect(nativeChatMarksNewMessages(createStore().getSettings())).toBe(false)
  })

  it('keeps the sidebar Mobile item shown for an existing profile after an offline write that spreads defaults', () => {
    writePersistedStateJson(dataFile(), JSON.stringify(legacyProfile({ theme: 'dark' })))
    updateAgentHookSettingsInProfileState(
      {
        dataFile: dataFile(),
        databaseFile: profileStateDatabaseFile(testState.dir),
        profileId: 'persistence-test'
      },
      true
    )
    expect(Object.hasOwn(readPersistedState().settings, 'showMobileButton')).toBe(false)
    expect(createStore().getSettings().showMobileButton).toBe(true)
  })

  it('keeps the sidebar Mobile item hidden for a telemetry-only profile written offline before its first load', () => {
    writeDataFile({
      settings: {
        telemetry: { optedIn: true, existedBeforeTelemetryRelease: true, installId: 'install-1' }
      }
    })
    updateAgentHookSettingsFromProfileState(
      {
        dataFile: dataFile(),
        databaseFile: profileStateDatabaseFile(testState.dir),
        profileId: 'persistence-test'
      },
      true
    )
    expect(readPersistedState().settings.showMobileButton).toBe(false)
    expect(createStore().getSettings().showMobileButton).toBe(false)
  })
})
