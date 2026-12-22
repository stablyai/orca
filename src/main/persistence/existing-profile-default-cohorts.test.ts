import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nativeChatMarksNewMessages } from '../../shared/native-chat/settings/native-chat-appearance-settings'
import { nativeChatQueueFollowUps } from '../../shared/native-chat/input/composer/native-chat-follow-up-behavior'
import { isOrcaChatHistoryNoticeEligible } from '../../shared/perf-notices/perf-notice-settings'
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
import { openProfileStateDatabase } from './profile-state/database/profile-state-database'
import { readProfileStateRevision } from './profile-state/database/profile-state-revision'
import { writeProfileStateDomains } from './profile-state/documents/profile-state-domain-writes'
import * as versionedExport from './profile-state/legacy-json/profile-state-versioned-export'
import {
  updateAgentHookSettingsFromProfileState,
  updateAgentHookSettingsInProfileState
} from './profile-state/offline-access/profile-state-offline-settings'
import { initializeNewOrcaProfileState } from '../orca-profiles/storage/new-profile-state'
import { getOrcaProfileDataFile } from '../orca-profiles/profile-storage-paths'
import { Store } from './loading-store/store'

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

  it('keeps a status bar selection saved on a fresh profile when the profile is reopened', async () => {
    const store = createStore()
    store.updateUI({ statusBarItems: ['claude', 'ssh'] })
    await store.flushAsync()
    await closeTestStores()
    expect(createStore().getUI().statusBarItems).toEqual(['claude', 'ssh'])
  })

  it('preserves new profile defaults and opt-outs for the app rail and Activity Center across restarts', async () => {
    const store = createStore()
    const newProfileDefaults = {
      experimentalAppRail: true,
      experimentalActivityCenter: true,
      showPluginsButton: true,
      skillsPageAvailable: false,
      showMobileButton: false
    }
    expect(store.getSettings()).toMatchObject(newProfileDefaults)
    await store.flushAsync()
    await closeTestStores()

    const reopened = createStore()
    expect(reopened.getSettings()).toMatchObject(newProfileDefaults)
    reopened.updateSettings({ experimentalActivityCenter: false, showPluginsButton: false })
    await reopened.flushAsync()
    await closeTestStores()

    const afterActivityOff = createStore()
    expect(afterActivityOff.getSettings()).toMatchObject({
      experimentalAppRail: true,
      showPluginsButton: false,
      experimentalActivityCenter: false
    })
    afterActivityOff.updateSettings({ experimentalActivityCenter: true })
    afterActivityOff.updateSettings({ experimentalAppRail: false })
    await afterActivityOff.flushAsync()
    await closeTestStores()

    expect(createStore().getSettings()).toMatchObject({
      experimentalAppRail: false,
      experimentalActivityCenter: false
    })
  })

  it('starts App rail and Activity Center on for a profile created before its first load, through that load', async () => {
    await initializeNewOrcaProfileState('persistence-test', undefined, testState.dir)
    const createdFile = getOrcaProfileDataFile('persistence-test', testState.dir)
    expect(readPersistedState(createdFile).settings).toMatchObject({
      experimentalAppRail: true,
      experimentalActivityCenter: true
    })
    for (let run = 0; run < 2; run++) {
      const store = createSqliteTestStore(Store, { dataFile: createdFile })
      expect(store.getSettings()).toMatchObject({
        experimentalAppRail: true,
        experimentalActivityCenter: true
      })
      await store.flushAsync()
      await closeTestStores()
    }
  })

  it('keeps first-session Recent sort, Option as Alt and card choices of a new profile across restart', async () => {
    const store = createStore()
    store.updateUI({ sortBy: 'recent', worktreeCardProperties: ['status', 'unread'] })
    store.updateSettings({ terminalMacOptionAsAlt: 'true' })
    await store.flushAsync()
    await closeTestStores()

    const reopened = createStore()
    expect(reopened.getUI().sortBy).toBe('recent')
    expect(reopened.getUI().worktreeCardProperties).toEqual(['status', 'unread'])
    expect(reopened.getSettings().terminalMacOptionAsAlt).toBe('true')
  })

  it('keeps Activity Center coupled to App rail on settings updates', () => {
    const store = createStore()
    store.updateSettings({ experimentalAppRail: false })
    expect(store.getSettings().experimentalActivityCenter).toBe(false)
    store.updateSettings({ experimentalActivityCenter: true })
    expect(store.getSettings().experimentalActivityCenter).toBe(false)

    store.updateSettings({ experimentalAppRail: true, experimentalActivityCenter: true })
    expect(store.getSettings().experimentalAppRail).toBe(true)
    expect(store.getSettings().experimentalActivityCenter).toBe(true)

    store.updateSettings({ experimentalAppRail: false })
    expect(store.getSettings().experimentalAppRail).toBe(false)
    expect(store.getSettings().experimentalActivityCenter).toBe(false)
  })

  it('keeps App rail and Activity Center off for an existing profile without a choice, keeps saved choices, and starts telemetry-only secondary profiles on', async () => {
    const railAndActivity = (store: Store) => {
      const { experimentalAppRail, experimentalActivityCenter } = store.getSettings()
      return [experimentalAppRail, experimentalActivityCenter]
    }
    writeDataFile(legacyProfile({ theme: 'dark' }))
    const existing = createStore()
    expect(railAndActivity(existing)).toEqual([false, false])
    await existing.flushAsync()
    await closeTestStores()
    expect(readPersistedState().settings).toMatchObject({
      experimentalAppRail: false,
      experimentalActivityCenter: false
    })
    expect(railAndActivity(createStore())).toEqual([false, false])
    await closeTestStores()

    writeDataFile(legacyProfile({ experimentalAppRail: false }))
    expect(railAndActivity(createStore())).toEqual([false, false])
    await closeTestStores()

    // Rail opted in before Activity Center existed: Activity Center stays off.
    writeDataFile(legacyProfile({ experimentalAppRail: true }))
    expect(railAndActivity(createStore())).toEqual([true, false])
    await closeTestStores()

    writeDataFile(legacyProfile({ experimentalAppRail: true, experimentalActivityCenter: true }))
    expect(railAndActivity(createStore())).toEqual([true, true])
    await closeTestStores()

    writeDataFile(legacyProfile({ experimentalAppRail: false, experimentalActivityCenter: false }))
    expect(railAndActivity(createStore())).toEqual([false, false])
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
    const secondary = createStore()
    expect(railAndActivity(secondary)).toEqual([true, true])
    expect(secondary.getSettings().skillsPageAvailable).toBe(false)
    expect(secondary.getSettings().showPluginsButton).toBe(true)
  })

  it('keeps legacy Skills, Mobile and Plugins visibility unless the profile saved a choice', async () => {
    writeDataFile(legacyProfile({ theme: 'dark' }))
    const existing = createStore()
    expect(existing.getSettings().skillsPageAvailable).toBe(true)
    expect(existing.getSettings().showMobileButton).toBe(true)
    expect(existing.getSettings().showPluginsButton).toBe(false)
    await existing.flushAsync()
    await closeTestStores()
    expect(readPersistedState().settings.showMobileButton).toBe(true)
    expect(createStore().getSettings().showMobileButton).toBe(true)
    await closeTestStores()

    writeDataFile(legacyProfile({ showMobileButton: false, showPluginsButton: true }))
    const customized = createStore().getSettings()
    expect(customized.showMobileButton).toBe(false)
    expect(customized.showPluginsButton).toBe(true)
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

  it('marks the Agent Dashboard as enabled before only for profiles that turned it on', async () => {
    const everEnabled = (settings: Record<string, unknown>) => {
      writeDataFile(legacyProfile(settings))
      return createStore().getSettings().experimentalAgentDashboardEverEnabled
    }
    expect(everEnabled({ theme: 'dark' })).toBe(false)
    await closeTestStores()
    // v1.4.156-v1.4.175 saved 'in-window' into every profile as the default.
    expect(everEnabled({ experimentalAgentDashboardMode: 'in-window' })).toBe(false)
    await closeTestStores()
    expect(
      everEnabled({
        experimentalAgentDashboardPopout: false,
        experimentalAgentDashboardMode: 'popout'
      })
    ).toBe(true)
    await closeTestStores()

    writeDataFile(legacyProfile({ experimentalAgentDashboardPopout: true }))
    const enabled = createStore()
    expect(enabled.getSettings().experimentalAgentDashboardEverEnabled).toBe(true)
    enabled.updateSettings({ experimentalAgentDashboardPopout: false })
    expect(enabled.getSettings().experimentalAgentDashboardEverEnabled).toBe(true)
    await enabled.flushAsync()
    await closeTestStores()
    expect(createStore().getSettings()).toMatchObject({
      experimentalAgentDashboardPopout: false,
      experimentalAgentDashboardEverEnabled: true
    })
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

  const telemetryOnlyProfile = {
    settings: {
      telemetry: { optedIn: true, existedBeforeTelemetryRelease: false, installId: 'install-1' }
    }
  }
  const excludedNewProfileAudience = { version: 1, membership: 'excluded', basis: 'new-profile' }
  const noCardNotices = { worktreeCardsIntroNoticeSeen: true, worktreeCardsUpdateNoticeSeen: true }
  const noFreshProfileNotices = {
    ...noCardNotices,
    statusBarCompactChangeNoticeDismissed: true,
    usagePercentageDisplayChangeNoticeDismissed: true
  }
  const offlineLocation = () => ({
    dataFile: dataFile(),
    databaseFile: profileStateDatabaseFile(testState.dir),
    profileId: 'persistence-test'
  })

  async function expectCardsAcrossRestart(
    open: () => Store,
    newCards: boolean,
    notices: Record<string, boolean>,
    hooksEnabled?: boolean,
    chatUiTip?: ReturnType<Store['getChatUiLaunchTipVariant']>
  ): Promise<void> {
    for (let run = 0; run < 2; run++) {
      const store = open()
      expect(store.getSettings().experimentalNewWorktreeCardStyle).toBe(newCards)
      expect(store.getUI()).toMatchObject(notices)
      if (hooksEnabled !== undefined) {
        expect(store.getSettings().agentStatusHooksEnabled).toBe(hooksEnabled)
      }
      if (chatUiTip !== undefined) {
        expect(store.getChatUiLaunchTipVariant()).toBe(chatUiTip)
      }
      await store.flushAsync()
      await closeTestStores()
    }
  }

  it.each([
    [
      'inherited opt-in',
      { optedIn: true, installId: 'inherited', existedBeforeTelemetryRelease: true }
    ],
    [
      'inherited opt-out',
      { optedIn: false, installId: 'inherited', existedBeforeTelemetryRelease: true }
    ],
    ['no consent', undefined]
  ] as const)(
    'starts a profile created with %s on the new cards without notices',
    async (_, telemetry) => {
      await initializeNewOrcaProfileState('persistence-test', telemetry, testState.dir)
      const createdFile = getOrcaProfileDataFile('persistence-test', testState.dir)
      expect(readPersistedState(createdFile).chatUiLaunchTipAudience).toEqual(
        excludedNewProfileAudience
      )
      await expectCardsAcrossRestart(
        () => createSqliteTestStore(Store, { dataFile: createdFile }),
        true,
        noCardNotices,
        undefined,
        'none'
      )
    }
  )

  // Preservation controls: these pass with or without the fix.
  it('starts a new profile on the new cards without notices and keeps a later Classic choice', async () => {
    await expectCardsAcrossRestart(createStore, true, noCardNotices, undefined, 'none')
    expect(readPersistedState().chatUiLaunchTipAudience).toEqual(excludedNewProfileAudience)
    const store = createStore()
    store.updateSettings({ experimentalNewWorktreeCardStyle: false })
    await store.flushAsync()
    await closeTestStores()
    await expectCardsAcrossRestart(createStore, false, noCardNotices)
  })

  it.each([
    ['saved Classic', { experimentalNewWorktreeCardStyle: false }, false, true, false],
    ['saved New', { experimentalNewWorktreeCardStyle: true }, true, false, false],
    ['no saved choice', { theme: 'dark' }, false, false, false]
  ])(
    'keeps an existing profile with %s on its cards and notice state',
    async (_, settings, newCards, introSeen, updateSeen) => {
      const notices = {
        worktreeCardsIntroNoticeSeen: introSeen,
        worktreeCardsUpdateNoticeSeen: updateSeen
      }
      writeDataFile({ ...legacyProfile(settings), ui: notices })
      await expectCardsAcrossRestart(createStore, newCards, notices)
    }
  )

  it('excludes raw telemetry-only startup from the Chat UI upgrade across restart', async () => {
    writeDataFile(telemetryOnlyProfile)
    await expectCardsAcrossRestart(createStore, true, noCardNotices, undefined, 'none')
    expect(readPersistedState().chatUiLaunchTipAudience).toEqual(excludedNewProfileAudience)
  })

  const offlineFreshProfiles = [
    ['an absent profile', undefined],
    ['telemetry-only JSON', telemetryOnlyProfile]
  ] as const

  async function expectOfflineFreshProfile(): Promise<void> {
    const persisted = readPersistedState()
    expect(persisted.chatUiLaunchTipAudience).toEqual(excludedNewProfileAudience)
    expect(persisted.settings.agentStatusHooksEnabled).toBe(false)
    await expectCardsAcrossRestart(createStore, true, noFreshProfileNotices, false, 'none')
  }

  it.each(offlineFreshProfiles)(
    'starts %s on the new cards without notices after an offline hooks change',
    async (_, saved) => {
      if (saved) {
        writeDataFile(saved)
      }
      updateAgentHookSettingsFromProfileState(offlineLocation(), false)
      await expectOfflineFreshProfile()
    }
  )

  function interruptOfflineHooksAfterPublishing(): void {
    const exportFailure = new Error('interrupted before writing the recovery export')
    const writeExport = vi
      .spyOn(versionedExport, 'writeVersionedProfileStateExport')
      .mockImplementationOnce(() => {
        throw exportFailure
      })
    try {
      const location = offlineLocation()
      expect(() => updateAgentHookSettingsFromProfileState(location, false)).toThrow(exportFailure)
      expect(existsSync(location.databaseFile)).toBe(true)
      const published = readPersistedState()
      expect(published.chatUiLaunchTipAudience).toEqual(excludedNewProfileAudience)
      expect(published.settings.agentStatusHooksEnabled).not.toBe(false)
    } finally {
      writeExport.mockRestore()
    }
  }

  it.each(offlineFreshProfiles)(
    'opens %s without notices after publication interrupted the offline hooks change',
    async (_, saved) => {
      if (saved) {
        writeDataFile(saved)
      }
      interruptOfflineHooksAfterPublishing()
      await expectCardsAcrossRestart(createStore, true, noFreshProfileNotices, undefined, 'none')
    }
  )

  it.each(offlineFreshProfiles)(
    'retries an interrupted offline hooks change for %s before reopening',
    async (_, saved) => {
      if (saved) {
        writeDataFile(saved)
      }
      interruptOfflineHooksAfterPublishing()
      updateAgentHookSettingsFromProfileState(offlineLocation(), false)
      await expectOfflineFreshProfile()
    }
  )

  it('seeds fresh notices on an already imported telemetry-only SQLite profile', async () => {
    writePersistedStateJson(dataFile(), JSON.stringify(telemetryOnlyProfile))
    updateAgentHookSettingsFromProfileState(offlineLocation(), false)
    await expectOfflineFreshProfile()
  })

  it('seeds fresh notices on a telemetry-only SQLite profile whose run history was removed', async () => {
    writePersistedStateJson(
      dataFile(),
      JSON.stringify({ ...telemetryOnlyProfile, automationRuns: [{ id: 'run-1' }] })
    )
    const { databaseFile, profileId } = offlineLocation()
    const { db } = openProfileStateDatabase(databaseFile, profileId)
    try {
      writeProfileStateDomains(db, {
        expectedRevision: readProfileStateRevision(db),
        replacements: [{ domain: 'automationRuns', payload: null }]
      })
    } finally {
      db.close()
    }
    expect(readPersistedState()).toEqual(telemetryOnlyProfile)
    updateAgentHookSettingsFromProfileState(offlineLocation(), false)
    await expectOfflineFreshProfile()
  })

  it('seeds fresh notices on an empty revision-zero SQLite profile', async () => {
    const { databaseFile, profileId } = offlineLocation()
    openProfileStateDatabase(databaseFile, profileId).db.close()
    updateAgentHookSettingsFromProfileState(offlineLocation(), false)
    await expectOfflineFreshProfile()
    // The default UI's markers survive, so the setup guide skips legacy progress handling.
    expect(createStore().getUI().setupGuideBrowserMilestoneMigrated).toBe(true)
  })

  it.each([
    ['missing', () => {}],
    [
      'revision-zero',
      () => {
        const { databaseFile, profileId } = offlineLocation()
        openProfileStateDatabase(databaseFile, profileId).db.close()
      }
    ]
  ])(
    'keeps the default Recent sort of a %s profile first written by an offline hooks change',
    (_name, prepareProfile) => {
      prepareProfile()
      updateAgentHookSettingsFromProfileState(offlineLocation(), false)
      expect(createStore().getUI().sortBy).toBe('recent')
    }
  )

  it.each([
    ['Classic', false, true, false],
    ['New', true, false, true]
  ])(
    'keeps a saved %s choice and notice state through an offline hooks change',
    async (_, newCards, introSeen, compactDismissed) => {
      const notices = {
        worktreeCardsIntroNoticeSeen: introSeen,
        worktreeCardsUpdateNoticeSeen: false,
        statusBarCompactChangeNoticeDismissed: compactDismissed,
        usagePercentageDisplayChangeNoticeDismissed: !compactDismissed
      }
      writeDataFile({
        ...legacyProfile({ experimentalNewWorktreeCardStyle: newCards }),
        ui: notices
      })
      updateAgentHookSettingsFromProfileState(offlineLocation(), false)
      await expectCardsAcrossRestart(createStore, newCards, notices, false)
    }
  )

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

  it.each([
    [
      'eligible',
      { version: 1, membership: 'eligible', basis: 'chat-ui-off' },
      { version: 1, membership: 'eligible', basis: 'chat-ui-off' },
      'chat-ui-off'
    ],
    [
      'excluded',
      { version: 1, membership: 'excluded', basis: 'new-profile' },
      { version: 1, membership: 'excluded', basis: 'new-profile' },
      'none'
    ],
    [
      'malformed',
      { version: 0, membership: 'eligible', basis: 'chat-ui-off' },
      { version: 1, membership: 'excluded', basis: 'unreadable-record' },
      'none'
    ]
  ] as const)(
    'preserves a saved %s Chat UI audience through the offline write before interpreting it on load',
    async (_, saved, loaded, variant) => {
      writePersistedStateJson(
        dataFile(),
        JSON.stringify({ ...telemetryOnlyProfile, chatUiLaunchTipAudience: saved })
      )
      updateAgentHookSettingsFromProfileState(offlineLocation(), false)
      expect(readPersistedState().chatUiLaunchTipAudience).toEqual(saved)
      for (let run = 0; run < 2; run++) {
        const store = createStore()
        expect(store.getChatUiLaunchTipVariant()).toBe(variant)
        await store.flushAsync()
        await closeTestStores()
        expect(readPersistedState().chatUiLaunchTipAudience).toEqual(loaded)
      }
    }
  )

  it('keeps a telemetry settings row with existing UI state eligible for the Chat UI upgrade', async () => {
    writePersistedStateJson(
      dataFile(),
      JSON.stringify({ ...telemetryOnlyProfile, ui: { sidebarWidth: 300 } })
    )
    updateAgentHookSettingsFromProfileState(offlineLocation(), false)
    expect(readPersistedState().chatUiLaunchTipAudience).toBeUndefined()
    const store = createStore()
    expect(store.getChatUiLaunchTipVariant()).toBe('chat-ui-off')
    await store.flushAsync()
    expect(readPersistedState().chatUiLaunchTipAudience).toEqual({
      version: 1,
      membership: 'eligible',
      basis: 'chat-ui-off'
    })
  })

  it('keeps an existing Chat UI opt-in eligible when recording its audience', async () => {
    writeDataFile(legacyProfile({ experimentalNativeChat: true }))
    const store = createStore()
    expect(store.getChatUiLaunchTipVariant()).toBe('chat-ui-on')
    expect(store.getSettings().agentDefaultSurface).toBe('chat')
    await store.flushAsync()
    expect(readPersistedState().chatUiLaunchTipAudience).toEqual({
      version: 1,
      membership: 'eligible',
      basis: 'chat-ui-on'
    })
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

  it('queues chat follow-ups only for existing profiles without a choice', async () => {
    const fresh = createStore()
    expect(nativeChatQueueFollowUps(fresh.getSettings())).toBe(false)
    await fresh.flushAsync()
    await closeTestStores()
    expect(nativeChatQueueFollowUps(createStore().getSettings())).toBe(false)
    await closeTestStores()

    writeDataFile(legacyProfile({ theme: 'dark' }))
    const existing = createStore()
    expect(nativeChatQueueFollowUps(existing.getSettings())).toBe(true)
    await existing.flushAsync()
    await closeTestStores()
    expect(nativeChatQueueFollowUps(createStore().getSettings())).toBe(true)
    await closeTestStores()

    writeDataFile(legacyProfile({ nativeChatQueueFollowUps: true }))
    expect(nativeChatQueueFollowUps(createStore().getSettings())).toBe(true)
    await closeTestStores()

    writeDataFile(legacyProfile({ nativeChatQueueFollowUps: false }))
    expect(nativeChatQueueFollowUps(createStore().getSettings())).toBe(false)
  })

  it('shows the chat Continue in terminal button only for existing profiles without a choice', async () => {
    const shown = () => createStore().getSettings().nativeChatContinueInTerminalButton
    const fresh = createStore()
    expect(fresh.getSettings().nativeChatContinueInTerminalButton).toBe(false)
    await fresh.flushAsync()
    await closeTestStores()
    expect(shown()).toBe(false)
    await closeTestStores()

    writeDataFile(legacyProfile({ theme: 'dark' }))
    const existing = createStore()
    expect(existing.getSettings().nativeChatContinueInTerminalButton).toBe(true)
    await existing.flushAsync()
    await closeTestStores()
    expect(shown()).toBe(true)
    await closeTestStores()

    writeDataFile(legacyProfile({ nativeChatContinueInTerminalButton: false }))
    expect(shown()).toBe(false)
  })

  it('keeps New messages on for an existing profile after an offline write that spreads defaults', async () => {
    writePersistedStateJson(dataFile(), JSON.stringify(legacyProfile({ theme: 'dark' })))
    updateAgentHookSettingsFromProfileState(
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
    await initializeNewOrcaProfileState('created', undefined, testState.dir)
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

  it('keeps App rail and Activity Center off for an existing profile after an offline write that spreads defaults', () => {
    writePersistedStateJson(dataFile(), JSON.stringify(legacyProfile({ theme: 'dark' })))
    updateAgentHookSettingsInProfileState(offlineLocation(), true)
    const persisted = readPersistedState().settings
    expect(Object.hasOwn(persisted, 'showPluginsButton')).toBe(false)
    expect(Object.hasOwn(persisted, 'experimentalAppRail')).toBe(false)
    expect(Object.hasOwn(persisted, 'experimentalActivityCenter')).toBe(false)
    expect(createStore().getSettings()).toMatchObject({
      experimentalAppRail: false,
      experimentalActivityCenter: false
    })
  })

  it('starts App rail and Activity Center on for a never-loaded profile first written offline', () => {
    updateAgentHookSettingsFromProfileState(offlineLocation(), false)
    expect(readPersistedState().settings).toMatchObject({
      showPluginsButton: true,
      experimentalAppRail: true,
      experimentalActivityCenter: true
    })
    expect(createStore().getSettings()).toMatchObject({
      experimentalAppRail: true,
      experimentalActivityCenter: true
    })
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

  it('gates the large chat history tip to existing profiles whose deletion switch is off', async () => {
    // New profile: deleteOrcaChatsWithWorkspace starts on and tip cohort is frozen off even if later disabled.
    const fresh = createStore()
    expect(fresh.getSettings()).toMatchObject({
      deleteOrcaChatsWithWorkspace: true,
      orcaChatHistoryNoticeEligible: false
    })
    expect(isOrcaChatHistoryNoticeEligible(fresh.getSettings())).toBe(false)
    fresh.updateSettings({ deleteOrcaChatsWithWorkspace: false })
    expect(isOrcaChatHistoryNoticeEligible(fresh.getSettings())).toBe(false)
    await fresh.flushAsync()
    await closeTestStores()

    // Existing profile with setting off: eligible for the tip.
    rmSync(testState.dir, { recursive: true, force: true })
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-default-cohorts-'))
    writePersistedStateJson(dataFile(), JSON.stringify(legacyProfile({ theme: 'dark' })))
    const existingOff = createStore()
    expect(existingOff.getSettings()).toMatchObject({
      deleteOrcaChatsWithWorkspace: false,
      orcaChatHistoryNoticeEligible: true
    })
    expect(isOrcaChatHistoryNoticeEligible(existingOff.getSettings())).toBe(true)
    // Turning the setting on immediately suppresses the tip.
    existingOff.updateSettings({ deleteOrcaChatsWithWorkspace: true })
    expect(isOrcaChatHistoryNoticeEligible(existingOff.getSettings())).toBe(false)
    await existingOff.flushAsync()
    await closeTestStores()

    // Existing profile with combined setting already on: never eligible.
    rmSync(testState.dir, { recursive: true, force: true })
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-default-cohorts-'))
    writePersistedStateJson(
      dataFile(),
      JSON.stringify(legacyProfile({ deleteChatHistoryWithWorkspace: true }))
    )
    const existingOn = createStore()
    expect(existingOn.getSettings()).toMatchObject({
      deleteOrcaChatsWithWorkspace: true,
      orcaChatHistoryNoticeEligible: true
    })
    expect(isOrcaChatHistoryNoticeEligible(existingOn.getSettings())).toBe(false)
  })
})
