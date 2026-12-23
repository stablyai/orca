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
import { profileStateDatabaseFile } from '../../shared/orca-profiles/profile-state-storage-paths'
import {
  updateAgentHookSettingsFromProfileState,
  updateAgentHookSettingsInProfileState
} from './profile-state/offline-access/profile-state-offline-settings'
import { initializeNewOrcaProfileState } from '../orca-profiles/storage/new-profile-state'
import { getOrcaProfileDataFile } from '../orca-profiles/profile-storage-paths'
import { migrateProfileProjectTransferParticipant } from '../orca-profiles/project-transfer/profile-project-transfer-migration'
import { normalizeProfileProjectState } from '../orca-profiles/project-transfer/profile-project-state-file'
import { sanitizeRendererSettingsUpdate } from '../ipc/settings/renderer-settings-update'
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

const TELEMETRY_ONLY = {
  settings: {
    telemetry: { optedIn: true, existedBeforeTelemetryRelease: true, installId: 'install-1' }
  }
}

const legacyProfile = (settings: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  repos: [],
  worktreeMeta: {},
  settings,
  ui: {},
  githubCache: { pr: {}, issue: {} },
  workspaceSession: {},
  ...extra
})

const offlineLocation = () => ({
  dataFile: dataFile(),
  databaseFile: profileStateDatabaseFile(testState.dir),
  profileId: 'persistence-test'
})

async function loadedCohort(): Promise<[boolean | undefined, boolean]> {
  const settings = createStore().getSettings()
  const result: [boolean | undefined, boolean] = [
    settings.floatingWorkspaceInSettings,
    settings.floatingTerminalEnabled
  ]
  await closeTestStores()
  return result
}

describe('floating workspace default cohort', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-floating-cohort-'))
    installFakeAppEnvironment({ getPath: () => testState.dir })
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('starts new profiles hidden and off, and keeps that across restarts', async () => {
    const store = createStore()
    await store.flushAsync()
    await closeTestStores()
    expect(await loadedCohort()).toEqual([false, false])
    await initializeNewOrcaProfileState('created', undefined, testState.dir)
    const created = readPersistedState(getOrcaProfileDataFile('created', testState.dir), 'created')
    expect(created.settings.floatingWorkspaceInSettings).toBe(false)
    expect(created.settings.floatingTerminalEnabled).toBe(false)
  })

  it('keeps existing profiles in Settings with their saved choice', async () => {
    writeDataFile(
      legacyProfile({ floatingTerminalDefaultedForAllUsers: true, floatingTerminalEnabled: false })
    )
    expect(await loadedCohort()).toEqual([true, false])
    rmSync(testState.dir, { recursive: true, force: true })
    writeDataFile(legacyProfile({ floatingTerminalDefaultedForAllUsers: true }))
    expect(await loadedCohort()).toEqual([true, true])
    rmSync(testState.dir, { recursive: true, force: true })
    // Unstamped existing profiles keep the old one-shot flip to on.
    writeDataFile(legacyProfile({ theme: 'dark', floatingTerminalEnabled: false }))
    expect(await loadedCohort()).toEqual([true, true])
  })

  it('treats a never-loaded telemetry-only profile as new', async () => {
    writeDataFile(TELEMETRY_ONLY)
    expect(await loadedCohort()).toEqual([false, false])
  })

  it('seeds new profiles before an offline write expands their settings', async () => {
    updateAgentHookSettingsFromProfileState(offlineLocation(), true)
    expect(await loadedCohort()).toEqual([false, false])
  })

  it('keeps every telemetry-only first-load cohort through an offline hook update', async () => {
    async function readCohorts() {
      const store = createStore()
      const settings = store.getSettings()
      const ui = store.getUI()
      await closeTestStores()
      return {
        tabSwitchKeybindingSeed: settings.tabSwitchKeybindingSeed,
        searchKeybindingSeed: settings.searchKeybindingSeed,
        nonMacSearchKeybindingSeed: settings.nonMacSearchKeybindingSeed,
        experimentalNewWorktreeCardStyle: settings.experimentalNewWorktreeCardStyle,
        experimentalWorktreeCardV2: settings.experimentalWorktreeCardV2,
        worktreeCardStyleInSettings: settings.worktreeCardStyleInSettings,
        experimentalAppRail: settings.experimentalAppRail,
        experimentalActivityCenter: settings.experimentalActivityCenter,
        showMobileButton: settings.showMobileButton,
        worktreeCardsIntroNoticeSeen: ui.worktreeCardsIntroNoticeSeen,
        worktreeCardsUpdateNoticeSeen: ui.worktreeCardsUpdateNoticeSeen,
        worktreeCardsV2IntroNoticeSeen: ui.worktreeCardsV2IntroNoticeSeen,
        worktreeCardsMinimalDisplayIntroSeen: ui.worktreeCardsMinimalDisplayIntroSeen,
        nativeChatMarkNewMessages: settings.nativeChatMarkNewMessages,
        nativeChatResumeWorkOnRestart: settings.nativeChatResumeWorkOnRestart,
        floatingWorkspaceInSettings: settings.floatingWorkspaceInSettings,
        floatingTerminalEnabled: settings.floatingTerminalEnabled,
        claudeCodeThemeSync: settings.claudeCodeThemeSync,
        claudeCodeThemeSyncOffer: settings.claudeCodeThemeSyncOffer,
        deleteOrcaChatsWithWorkspace: settings.deleteOrcaChatsWithWorkspace,
        deleteAgentTranscriptsWithWorkspace: settings.deleteAgentTranscriptsWithWorkspace
      }
    }

    writeDataFile(TELEMETRY_ONLY)
    const untouched = await readCohorts()
    expect(untouched).toEqual({
      tabSwitchKeybindingSeed: 'done',
      searchKeybindingSeed: 'done',
      nonMacSearchKeybindingSeed: 'done',
      experimentalNewWorktreeCardStyle: true,
      experimentalWorktreeCardV2: true,
      worktreeCardStyleInSettings: false,
      experimentalAppRail: true,
      experimentalActivityCenter: true,
      showMobileButton: false,
      worktreeCardsIntroNoticeSeen: true,
      worktreeCardsUpdateNoticeSeen: true,
      worktreeCardsV2IntroNoticeSeen: true,
      worktreeCardsMinimalDisplayIntroSeen: false,
      nativeChatMarkNewMessages: false,
      nativeChatResumeWorkOnRestart: false,
      floatingWorkspaceInSettings: false,
      floatingTerminalEnabled: false,
      claudeCodeThemeSync: false,
      claudeCodeThemeSyncOffer: 'pending',
      deleteOrcaChatsWithWorkspace: true,
      deleteAgentTranscriptsWithWorkspace: false
    })
    rmSync(testState.dir, { recursive: true, force: true })
    writeDataFile(TELEMETRY_ONLY)
    updateAgentHookSettingsFromProfileState(offlineLocation(), true)
    expect(await readCohorts()).toEqual(untouched)
    rmSync(testState.dir, { recursive: true, force: true })
    // An already imported telemetry-only SQLite profile must get the same first-load cohorts.
    writePersistedStateJson(dataFile(), JSON.stringify(TELEMETRY_ONLY))
    updateAgentHookSettingsFromProfileState(offlineLocation(), true)
    expect(await readCohorts()).toEqual(untouched)
  })

  it('keeps an existing root with telemetry-only settings existing', async () => {
    writeDataFile({ ...TELEMETRY_ONLY, repos: [makeRepo()], ui: { sidebarWidth: 300 } })
    updateAgentHookSettingsFromProfileState(offlineLocation(), true)
    expect((await loadedCohort())[0]).toBe(true)
  })

  it('keeps an unstamped existing profile on after an offline defaults spread', async () => {
    writeDataFile(legacyProfile({ theme: 'dark' }))
    updateAgentHookSettingsFromProfileState(offlineLocation(), true)
    expect(await loadedCohort()).toEqual([true, true])
  })

  it('seeds a provably empty SQLite authority', () => {
    // A fresh startup leaves an empty revision-zero database before its first write.
    openProfileStateDatabase(profileStateDatabaseFile(testState.dir), 'persistence-test').db.close()
    updateAgentHookSettingsFromProfileState(offlineLocation(), true)
    const store = createStore()
    expect(store.getSettings().floatingWorkspaceInSettings).toBe(false)
    expect(store.getSettings().floatingTerminalEnabled).toBe(false)
    expect(store.getSettings().experimentalNewWorktreeCardStyle).toBe(true)
    expect(store.getUI().worktreeCardsIntroNoticeSeen).toBe(true)
    expect(store.getUI().worktreeCardsUpdateNoticeSeen).toBe(true)
    expect(store.getUI().statusBarCompactChangeNoticeDismissed).toBe(true)
    expect(store.getUI().usagePercentageDisplayChangeNoticeDismissed).toBe(true)
    expect(store.getUI().projectOrderManualDefaultNoticeDismissed).toBe(true)
  })

  it('seeds new worktree cards and suppresses card notices when creating a new profile', async () => {
    await initializeNewOrcaProfileState('created', undefined, testState.dir)
    const created = readPersistedState(getOrcaProfileDataFile('created', testState.dir), 'created')
    expect(created.settings.experimentalNewWorktreeCardStyle).toBe(true)
    expect(created.ui.worktreeCardsIntroNoticeSeen).toBe(true)
    expect(created.ui.worktreeCardsUpdateNoticeSeen).toBe(true)

    await initializeNewOrcaProfileState(
      'created-with-telemetry',
      TELEMETRY_ONLY.settings.telemetry,
      testState.dir
    )
    const withTelemetry = readPersistedState(
      getOrcaProfileDataFile('created-with-telemetry', testState.dir),
      'created-with-telemetry'
    )
    expect(withTelemetry.settings.experimentalNewWorktreeCardStyle).toBe(true)
    expect(withTelemetry.ui.worktreeCardsIntroNoticeSeen).toBe(true)
    expect(withTelemetry.ui.worktreeCardsUpdateNoticeSeen).toBe(true)
    expect(withTelemetry.ui.appRailIntroSeen).toBe(true)
  })

  it('preserves existing ui state when updating agent hooks on a non-empty SQLite authority', () => {
    writePersistedStateJson(
      dataFile(),
      JSON.stringify(
        legacyProfile(
          { theme: 'dark', experimentalNewWorktreeCardStyle: false },
          { ui: { sidebarWidth: 320, worktreeCardsIntroNoticeSeen: false } }
        )
      )
    )
    updateAgentHookSettingsInProfileState(offlineLocation(), true)
    const store = createStore()
    expect(store.getSettings().experimentalNewWorktreeCardStyle).toBe(false)
    expect(store.getUI().sidebarWidth).toBe(320)
    expect(store.getUI().worktreeCardsIntroNoticeSeen).toBe(false)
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
    expect(store.getChatUiLaunchTipVariant()).toBe('chat-ui-on')
    const settings = store.getSettings()
    expect(settings.floatingWorkspaceInSettings).toBe(false)
    expect(settings.floatingTerminalEnabled).toBe(false)
    expect(settings.theme).toBe('light')
    expect(settings.agentStatusHooksEnabled).toBe(true)
  })

  it('seeds a project-transfer target that has no state or only telemetry', () => {
    migrateProfileProjectTransferParticipant('target', testState.dir, {
      state: normalizeProfileProjectState({})
    })
    const target = readPersistedState(getOrcaProfileDataFile('target', testState.dir), 'target')
    expect(target.settings.floatingWorkspaceInSettings).toBe(false)
    expect(target.settings.floatingTerminalEnabled).toBe(false)

    // Inactive-profile JSON arrives untyped, exactly as the transfer reader parses it.
    const fromJson = (root: unknown) =>
      normalizeProfileProjectState(JSON.parse(JSON.stringify(root)))
    expect(fromJson(TELEMETRY_ONLY).settings.floatingWorkspaceInSettings).toBe(false)
    expect(
      fromJson({ ...TELEMETRY_ONLY, repos: [makeRepo()] }).settings.floatingWorkspaceInSettings
    ).toBeUndefined()
  })

  it('never accepts the main-owned keys from a renderer update', () => {
    expect(
      sanitizeRendererSettingsUpdate({
        floatingWorkspaceInSettings: true,
        floatingTerminalDefaultedForAllUsers: false,
        worktreeCardStyleInSettings: true,
        floatingTerminalEnabled: true
      })
    ).toEqual({ floatingTerminalEnabled: true })
  })

  it('skips the intro after an existing user turns App rail off and relaunches', async () => {
    writeDataFile({ repos: [makeRepo()], settings: { experimentalAppRail: true } })
    const store = createStore()
    await store.flushPendingOrThrowAsync({ trackedOnly: true })
    store.updateSettings({ experimentalAppRail: false })
    await store.flushPendingOrThrowAsync({ trackedOnly: true })
    expect(readPersistedState().ui.appRailIntroSeen).toBe(true)
    await closeTestStores()

    const reopened = createStore()
    expect(reopened.getSettings().experimentalAppRail).toBe(false)
    expect(reopened.getUI().appRailIntroSeen).toBe(true)
  })

  it('keeps existing v1/classic profiles on their card style with switcher, while new profiles get v2 without switcher', async () => {
    // Existing v1 profile: stays on v1, keeps switcher, v2 intro notice remains unseen.
    writeDataFile({
      repos: [makeRepo()],
      settings: { experimentalNewWorktreeCardStyle: true },
      ui: { worktreeCardsIntroNoticeSeen: true, worktreeCardsUpdateNoticeSeen: true }
    })
    const existingV1 = createStore()
    expect(existingV1.getSettings()).toMatchObject({
      experimentalNewWorktreeCardStyle: true,
      experimentalWorktreeCardV2: false,
      worktreeCardStyleInSettings: true
    })
    expect(existingV1.getUI().worktreeCardsV2IntroNoticeSeen).not.toBe(true)
    // Existing profiles keep the rail off and stay due for its one-time intro.
    expect(existingV1.getSettings().experimentalAppRail).toBe(false)
    expect(existingV1.getUI().appRailIntroSeen).not.toBe(true)
    await closeTestStores()

    // Existing Classic profile: stays on classic, keeps switcher.
    rmSync(testState.dir, { recursive: true, force: true })
    writeDataFile({
      repos: [makeRepo()],
      settings: { experimentalNewWorktreeCardStyle: false }
    })
    const existingClassic = createStore()
    expect(existingClassic.getSettings()).toMatchObject({
      experimentalNewWorktreeCardStyle: false,
      experimentalWorktreeCardV2: false,
      worktreeCardStyleInSettings: true
    })
    await closeTestStores()

    // Fresh profile: starts on v2 with no switcher and all notices marked seen.
    rmSync(testState.dir, { recursive: true, force: true })
    const fresh = createStore()
    expect(fresh.getSettings()).toMatchObject({
      experimentalNewWorktreeCardStyle: true,
      experimentalWorktreeCardV2: true,
      worktreeCardStyleInSettings: false
    })
    expect(fresh.getUI()).toMatchObject({
      worktreeCardsIntroNoticeSeen: true,
      worktreeCardsUpdateNoticeSeen: true,
      worktreeCardsV2IntroNoticeSeen: true,
      worktreeCardsMinimalDisplayIntroSeen: false,
      appRailIntroSeen: true
    })
  })
})
