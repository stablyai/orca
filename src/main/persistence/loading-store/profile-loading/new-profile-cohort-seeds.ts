import { homedir } from 'node:os'
import { NEW_PROFILE_CHAT_UI_LAUNCH_TIP_AUDIENCE } from '../../../../shared/feature-education/chat-ui-launch-tip-audience'
import { getDefaultPersistedState } from '../../../../shared/orca-profiles/constants'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { DEFAULT_EXPERIMENTAL_SETTINGS } from '../../../../shared/settings/default-experimental-settings'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'

const NEW_PROFILE_AGENT_HOOK_ADMISSION = { version: 1, state: 'candidate' } as const

/** What the first load would seed for a new profile; writers that run before it must seed the same. */
const PROFILE_COHORT_SEEDS = {
  tabSwitchKeybindingSeed: 'done',
  searchKeybindingSeed: 'done',
  nonMacSearchKeybindingSeed: 'done',
  nativeChatMarkNewMessages: false,
  nativeChatComposerDetails: true,
  floatingWorkspaceInSettings: false,
  claudeCodeThemeSync: false,
  claudeCodeThemeSyncOffer: 'pending',
  experimentalNewWorktreeCardStyle: DEFAULT_EXPERIMENTAL_SETTINGS.experimentalNewWorktreeCardStyle,
  experimentalWorktreeCardV2: DEFAULT_EXPERIMENTAL_SETTINGS.experimentalWorktreeCardV2,
  worktreeCardStyleInSettings: false,
  experimentalAppRail: DEFAULT_EXPERIMENTAL_SETTINGS.experimentalAppRail,
  showMobileButton: false,
  deleteOrcaChatsWithWorkspace: true,
  deleteAgentTranscriptsWithWorkspace: false
} as const satisfies Partial<GlobalSettings>

export const NEW_PROFILE_COHORT_SEEDS = {
  ...PROFILE_COHORT_SEEDS,
  agentHookAdmission: NEW_PROFILE_AGENT_HOOK_ADMISSION
} as const satisfies Partial<GlobalSettings>

export const NEW_PROFILE_WORKTREE_CARD_NOTICES = {
  worktreeCardsIntroNoticeSeen: true,
  worktreeCardsUpdateNoticeSeen: true,
  worktreeCardsV2IntroNoticeSeen: true,
  worktreeCardsMinimalDisplayIntroSeen: false
} as const satisfies Partial<PersistedState['ui']>

export const NEW_OFFLINE_PROFILE_NOTICES = {
  ...NEW_PROFILE_WORKTREE_CARD_NOTICES,
  statusBarCompactChangeNoticeDismissed: true,
  usagePercentageDisplayChangeNoticeDismissed: true
} as const satisfies Partial<PersistedState['ui']>

export const TELEMETRY_ONLY_PROFILE_COHORT_SEEDS = {
  ...PROFILE_COHORT_SEEDS,
  // Resume on restart uses saved-profile existence, independent of the rollout cohorts.
  nativeChatResumeWorkOnRestart: false
} as const satisfies Partial<GlobalSettings>

/** Secondary profiles start with only the install's telemetry consent, before their first load. */
export function isTelemetryOnlyProfile(profile: unknown): boolean {
  return readTelemetryOnlyProfileConsent(profile) !== undefined
}

function readTelemetryOnlyProfileConsent(profile: unknown): Record<string, unknown> | undefined {
  if (!isRecord(profile) || Object.keys(profile).length !== 1) {
    return undefined
  }
  const { settings } = profile
  if (!isRecord(settings) || Object.keys(settings).length !== 1 || !isRecord(settings.telemetry)) {
    return undefined
  }
  return settings.telemetry
}

export function newProfileSeededState(): PersistedState {
  const defaults = getDefaultPersistedState(homedir())
  return {
    ...defaults,
    settings: { ...defaults.settings, ...NEW_PROFILE_COHORT_SEEDS },
    ui: { ...defaults.ui, ...NEW_PROFILE_WORKTREE_CARD_NOTICES }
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
