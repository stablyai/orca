import type { ProfileLoadFindings } from './profile-load-findings'
import { sidebarPreviewActive } from '../../../../shared/settings/sidebar-sections-intro'
import { homedir } from 'node:os'
import {
  compareAppVersions,
  isValidAppVersion
} from '../../../../shared/app-lifecycle/identity/app-version'
import { NEW_PROFILE_CHAT_UI_LAUNCH_TIP_AUDIENCE } from '../../../../shared/feature-education/chat-ui-launch-tip-audience'
import { getDefaultPersistedState } from '../../../../shared/orca-profiles/constants'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { DEFAULT_EXPERIMENTAL_SETTINGS } from '../../../../shared/settings/default-experimental-settings'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { getDefaultWorkspaceCleanupRules } from '../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

/** What the first load would seed for a new profile; writers that run before it must seed the same. */
export const NEW_PROFILE_COHORT_SEEDS = {
  tabSwitchKeybindingSeed: 'done',
  searchKeybindingSeed: 'done',
  nonMacSearchKeybindingSeed: 'done',
  nativeChatMarkNewMessages: false,
  nativeChatQueueFollowUps: false,
  nativeChatComposerDetails: true,
  nativeChatContinueInTerminalButton: false,
  floatingWorkspaceInSettings: false,
  workspaceBoardAvailable: false,
  skillsPageAvailable: false,
  claudeCodeThemeSync: false,
  claudeCodeThemeSyncOffer: 'pending',
  experimentalNewWorktreeCardStyle: DEFAULT_EXPERIMENTAL_SETTINGS.experimentalNewWorktreeCardStyle,
  experimentalWorktreeCardV2: DEFAULT_EXPERIMENTAL_SETTINGS.experimentalWorktreeCardV2,
  worktreeCardStyleInSettings: false,
  experimentalAppRail: DEFAULT_EXPERIMENTAL_SETTINGS.experimentalAppRail,
  experimentalActivityCenter: DEFAULT_EXPERIMENTAL_SETTINGS.experimentalActivityCenter,
  showPluginsButton: true,
  experimentalUnifiedSidebar: true,
  unifiedSidebarView: { workspaces: false, threadGroupBy: 'none' },
  sidebarSectionsIntro: 'new',
  // For people who knew the old sidebar; an update never makes a new profile eligible.
  unifiedSidebarIntro: 'dismissed',
  experimentalNewAgentLoader: true,
  showMobileButton: false,
  deleteOrcaChatsWithWorkspace: true,
  deleteAgentTranscriptsWithWorkspace: false,
  terminalEqualizeSplitsNoticePending: false,
  orcaChatHistoryNoticeEligible: false,
  workspaceCleanupPolicy: getDefaultWorkspaceCleanupRules()
} as const satisfies Partial<GlobalSettings>

type SidebarIntro = GlobalSettings['sidebarSectionsIntro']

export function nextSidebarSectionsIntro(
  saved: SidebarIntro,
  existingProfile: boolean,
  version = process.env.ORCA_APP_VERSION
): SidebarIntro {
  // Profiles predating the shortcut have no version history.
  if (saved === undefined && existingProfile) {
    return 'ready'
  }
  if (saved === 'ready' || saved === 'dismissed' || sidebarPreviewActive(saved)) {
    return saved
  }
  if (!version || !isValidAppVersion(version)) {
    return saved ?? 'new'
  }
  if (
    !saved ||
    typeof saved !== 'object' ||
    typeof saved.version !== 'string' ||
    !isValidAppVersion(saved.version)
  ) {
    return { version }
  }
  return compareAppVersions(version, saved.version) > 0 ? 'ready' : saved
}

export function withSidebarSectionsIntro(
  state: PersistedState,
  existingProfile: boolean,
  runtime: { load: Pick<ProfileLoadFindings, 'requestSave'> }
): PersistedState {
  const saved = state.settings?.sidebarSectionsIntro
  const sidebarSectionsIntro = nextSidebarSectionsIntro(saved, existingProfile)
  if (saved === sidebarSectionsIntro) {
    return state
  }
  runtime.load.requestSave()
  return { ...state, settings: { ...state.settings, sidebarSectionsIntro } }
}

/** Boolean cohorts frozen on first load: on for any profile saved before, the seed for a new one. */
export const EXISTING_PROFILE_ON_COHORT_KEYS = [
  'floatingWorkspaceInSettings',
  'workspaceBoardAvailable',
  'skillsPageAvailable',
  'worktreeCardStyleInSettings',
  'nativeChatMarkNewMessages',
  'nativeChatQueueFollowUps',
  'nativeChatComposerDetails',
  'nativeChatContinueInTerminalButton',
  'terminalEqualizeSplitsNoticePending',
  'orcaChatHistoryNoticeEligible'
] as const satisfies readonly (keyof typeof NEW_PROFILE_COHORT_SEEDS)[]

/** Markers every load stamps; a profile first saved without them would have its own choices migrated as legacy on the next load. */
export const ONE_SHOT_MIGRATION_MARKERS = {
  settings: { terminalMacOptionAsAltMigrated: true },
  ui: {
    _sortBySmartMigrated: true,
    _agentsReadFilterDefaultedToUnread: true,
    _inlineAgentsDefaultedForAllUsers: true,
    _expandedWorktreeCardPropertiesDefaulted: true,
    _jiraIssueWorktreeCardPropertyDefaulted: true,
    _hostWorktreeCardPropertyDefaulted: true
  }
} as const satisfies { settings: Partial<GlobalSettings>; ui: Partial<PersistedState['ui']> }

export const NEW_PROFILE_WORKTREE_CARD_NOTICES = {
  worktreeCardsIntroNoticeSeen: true,
  worktreeCardsUpdateNoticeSeen: true,
  worktreeCardsV2IntroNoticeSeen: true,
  worktreeCardsMinimalDisplayIntroSeen: false
} as const satisfies Partial<PersistedState['ui']>

/** Hide change announcements a new user never saw and hold later nudges until onboarding settles. */
export const NEW_PROFILE_FIRST_RUN_UI_SEEDS = {
  appRailIntroSeen: true,
  botFollowUpsChangeNoticeSeen: true,
  codexTerminalServerIsolationNoticeSeen: true,
  codexSharedSettingsNoticeSeen: true,
  localBaseRefSuggestionFirstSkipped: false,
  onboardingSettled: false
} as const satisfies Partial<PersistedState['ui']>

export const NEW_PROFILE_UI_SEEDS = {
  groupBy: 'none',
  ...NEW_PROFILE_WORKTREE_CARD_NOTICES,
  ...NEW_PROFILE_FIRST_RUN_UI_SEEDS
} as const satisfies Partial<PersistedState['ui']>

export const NEW_OFFLINE_PROFILE_NOTICES = {
  ...NEW_PROFILE_UI_SEEDS,
  statusBarCompactChangeNoticeDismissed: true,
  usagePercentageDisplayChangeNoticeDismissed: true
} as const satisfies Partial<PersistedState['ui']>

export const TELEMETRY_ONLY_PROFILE_COHORT_SEEDS = {
  ...NEW_PROFILE_COHORT_SEEDS,
  // Resume on restart uses saved-profile existence, independent of the rollout cohorts.
  nativeChatResumeWorkOnRestart: false
} as const satisfies Partial<GlobalSettings>

/** Secondary profiles start with only the install's telemetry consent, before their first load. */
export function isTelemetryOnlyProfile(profile: unknown): boolean {
  return readTelemetryOnlyProfileConsent(profile) !== undefined
}

function readTelemetryOnlyProfileConsent(profile: unknown): Record<string, unknown> | undefined {
  if (!isPlainRecord(profile) || Object.keys(profile).length !== 1) {
    return undefined
  }
  const { settings } = profile
  if (
    !isPlainRecord(settings) ||
    Object.keys(settings).length !== 1 ||
    !isPlainRecord(settings.telemetry)
  ) {
    return undefined
  }
  return settings.telemetry
}

export function newProfileSeededState(): PersistedState {
  const defaults = getDefaultPersistedState(homedir())
  return {
    ...defaults,
    settings: {
      ...defaults.settings,
      ...NEW_PROFILE_COHORT_SEEDS,
      ...ONE_SHOT_MIGRATION_MARKERS.settings
    },
    ui: {
      ...defaults.ui,
      ...NEW_PROFILE_UI_SEEDS,
      ...ONE_SHOT_MIGRATION_MARKERS.ui
    }
  }
}

/** The CLI can't tell whether a desktop or a server opens the profile it makes, so it leaves the desktop's sidebar out. */
export function newOfflineProfileSeededState(): PersistedState {
  const seeded = newProfileSeededState()
  const {
    experimentalUnifiedSidebar: _unifiedSidebar,
    unifiedSidebarView: _unifiedSidebarView,
    ...settings
  } = seeded.settings
  return {
    ...seeded,
    settings,
    ui: { ...seeded.ui, groupBy: getDefaultPersistedState(homedir()).ui.groupBy }
  }
}

/** Seeds a telemetry-only root as new; any other root keeps its bytes and loads as existing. */
export function seedTelemetryOnlyProfileJson(rawJson: string): string {
  let root: unknown
  try {
    root = JSON.parse(rawJson)
  } catch {
    return rawJson
  }
  const telemetry = readTelemetryOnlyProfileConsent(root)
  if (!telemetry) {
    return rawJson
  }
  return JSON.stringify({
    settings: { telemetry, ...TELEMETRY_ONLY_PROFILE_COHORT_SEEDS },
    ui: NEW_OFFLINE_PROFILE_NOTICES,
    chatUiLaunchTipAudience: NEW_PROFILE_CHAT_UI_LAUNCH_TIP_AUDIENCE
  })
}
