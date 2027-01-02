import { randomUUID } from 'node:crypto'
import {
  isTelemetryInstallId,
  parseOnboardingAgentSurfaceCohort,
  type OnboardingAgentSurfaceCohort
} from '#shared/telemetry/telemetry-settings-types'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import {
  NEW_PROFILE_CHAT_UI_LAUNCH_TIP_AUDIENCE,
  parseChatUiLaunchTipAudience,
  type ChatUiLaunchTipAudience
} from '#shared/feature-education/chat-ui-launch-tip-audience'
import { upgradedPaneHeaderPins } from '#shared/workspace-layout/pane-header-buttons'
import { carriedChatUiLaunchSettings } from '#shared/native-chat/settings/native-chat-providers'
import { savedChatUiWithTerminalDefaultView } from '../../applying-settings/terminal-settings-migrations'

import type { StoreRuntimeState } from '../store-runtime-state'
import {
  EXISTING_PROFILE_ON_COHORT_KEYS,
  isTelemetryOnlyProfile,
  NEW_PROFILE_COHORT_SEEDS,
  NEW_PROFILE_UI_SEEDS,
  ONE_SHOT_MIGRATION_MARKERS,
  withSidebarSectionsIntro
} from './new-profile-cohort-seeds'
import { isPlainRecord } from '#shared/validation/plain-record'

const APP_RAIL_ROLLOUT_KEYS = [
  'experimentalAppRail',
  'experimentalActivityCenter',
  'showPluginsButton'
] as const

export class LoadedCohortMigrationOperations {
  constructor(
    private readonly runtime: Pick<StoreRuntimeState, 'load'> &
      Partial<Pick<StoreRuntimeState, 'leaveUsageSharingUnset' | 'serverProfile'>>
  ) {}

  /** Freezes each rollout's new-or-existing cohort on first load, before a save makes a fresh install look existing. */
  migrateCohortSeeds(state: PersistedState, fileExistedOnLoad: boolean): PersistedState {
    const existingProfile = fileExistedOnLoad && !isTelemetryOnlyProfile(state)
    state = withSidebarSectionsIntro(state, existingProfile, this.runtime)
    for (const key of [
      'tabSwitchKeybindingSeed',
      'searchKeybindingSeed',
      'nonMacSearchKeybindingSeed'
    ] as const) {
      const existing = state.settings?.[key]
      if (existing === 'legacy' || existing === 'done') {
        continue
      }
      // Freeze each rollout's cohort before saving makes a fresh install appear existing.
      this.runtime.load.requestSave()
      state = {
        ...state,
        settings: {
          ...state.settings,
          [key]:
            existing === 'pending' || existingProfile ? 'legacy' : NEW_PROFILE_COHORT_SEEDS[key]
        }
      }
    }
    // Not defaults: a writer that spreads defaults into saved settings would turn existing profiles off.
    for (const key of EXISTING_PROFILE_ON_COHORT_KEYS) {
      if (typeof state.settings?.[key] !== 'boolean') {
        this.runtime.load.requestSave()
        state = {
          ...state,
          settings: { ...state.settings, [key]: existingProfile || NEW_PROFILE_COHORT_SEEDS[key] }
        }
      }
    }
    if (state.settings.paneHeaderOverflowMigrated !== true) {
      this.runtime.load.requestSave()
      state = {
        ...state,
        settings: {
          ...state.settings,
          paneHeaderOverflowMigrated: true,
          paneHeaderPinnedButtons: upgradedPaneHeaderPins(state.settings),
          // Older profiles automatically received true, indistinguishable from opting in.
          nativeChatContinueInTerminalButton: false
        }
      }
    }
    if (!existingProfile && state.settings?.unifiedSidebarIntro === undefined) {
      this.runtime.load.requestSave()
      state = {
        ...state,
        settings: {
          ...state.settings,
          unifiedSidebarIntro: NEW_PROFILE_COHORT_SEEDS.unifiedSidebarIntro
        }
      }
    }
    // Saved profiles stay unset, not off, so a later default can still reach them.
    if (
      !existingProfile &&
      !this.runtime.serverProfile &&
      state.settings?.experimentalUnifiedSidebar === undefined
    ) {
      this.runtime.load.requestSave()
      state = {
        ...state,
        settings: {
          ...state.settings,
          experimentalUnifiedSidebar: NEW_PROFILE_COHORT_SEEDS.experimentalUnifiedSidebar,
          unifiedSidebarView: NEW_PROFILE_COHORT_SEEDS.unifiedSidebarView
        }
      }
    }
    if (!existingProfile && !this.runtime.serverProfile) {
      this.runtime.load.requestSave()
      state = {
        ...state,
        settings: {
          ...state.settings,
          agentDefaultSurface: NEW_PROFILE_COHORT_SEEDS.agentDefaultSurface
        }
      }
    }
    if (!fileExistedOnLoad) {
      state = {
        ...state,
        settings: { ...state.settings, ...ONE_SHOT_MIGRATION_MARKERS.settings },
        ui: { ...state.ui, ...ONE_SHOT_MIGRATION_MARKERS.ui }
      }
    }
    if (state.settings?.claudeCodeThemeSyncOffer === undefined) {
      this.runtime.load.requestSave()
      // Why every profile: settings.json is global, so even a fresh profile must not restyle Claude Code unasked.
      state = {
        ...state,
        settings: {
          ...state.settings,
          claudeCodeThemeSync: NEW_PROFILE_COHORT_SEEDS.claudeCodeThemeSync,
          claudeCodeThemeSyncOffer: NEW_PROFILE_COHORT_SEEDS.claudeCodeThemeSyncOffer
        }
      }
    }
    return state
  }

  /** Reads the retired Chat UI switch from the raw profile, before load strips it. */
  captureChatUiLaunchTipAudience(savedProfile: unknown): ChatUiLaunchTipAudience {
    const saved = isPlainRecord(savedProfile) ? savedProfile.chatUiLaunchTipAudience : undefined
    const kept = saved === undefined ? null : parseChatUiLaunchTipAudience(saved)
    if (kept) {
      return kept
    }
    // Persist this decision before later settings changes can alter the apparent audience.
    this.runtime.load.requestSave()
    if (!isPlainRecord(savedProfile) || isTelemetryOnlyProfile(savedProfile)) {
      return NEW_PROFILE_CHAT_UI_LAUNCH_TIP_AUDIENCE
    }
    if (saved !== undefined) {
      // Never rederive a damaged audience record from current settings.
      return { version: 1, membership: 'excluded', basis: 'unreadable-record' }
    }
    const settings = isPlainRecord(savedProfile.settings) ? savedProfile.settings : undefined
    // Opt-ins saved with new tabs opening in the terminal were kept on the terminal, so they count as off.
    const chatUiOn =
      settings?.experimentalNativeChat === true && !savedChatUiWithTerminalDefaultView(settings)
    return { version: 1, membership: 'eligible', basis: chatUiOn ? 'chat-ui-on' : 'chat-ui-off' }
  }

  /** Runs with the audience capture that first records the profile, so it applies once and in the same save. */
  carryChatUiChoices(
    state: PersistedState,
    savedProfile: unknown,
    audience: ChatUiLaunchTipAudience
  ): PersistedState {
    if (
      !isPlainRecord(savedProfile) ||
      savedProfile.chatUiLaunchTipAudience !== undefined ||
      (audience.basis !== 'chat-ui-on' && audience.basis !== 'chat-ui-off')
    ) {
      return state
    }
    const saved = isPlainRecord(savedProfile.settings) ? savedProfile.settings : undefined
    const launchSettings = carriedChatUiLaunchSettings(
      saved?.nativeChatProviders,
      audience.basis === 'chat-ui-on'
    )
    this.runtime.load.requestSave()
    return { ...state, settings: { ...state.settings, ...launchSettings } }
  }

  /** Resume on restart defaults on for new profiles; profiles saved before without a choice keep it off. */
  keepResumeOnRestartOffForExistingProfiles(
    state: PersistedState,
    savedProfile: unknown
  ): PersistedState {
    if (!isPlainRecord(savedProfile)) {
      return state
    }
    const saved = isPlainRecord(savedProfile.settings) ? savedProfile.settings : undefined
    if (typeof saved?.nativeChatResumeWorkOnRestart === 'boolean') {
      return state
    }
    this.runtime.load.requestSave()
    return { ...state, settings: { ...state.settings, nativeChatResumeWorkOnRestart: false } }
  }

  /** New profiles start on Minimal (v2); existing profiles keep Classic or PR focused (v1) until they opt in. */
  seedWorktreeCardStyle(state: PersistedState, savedProfile: unknown): PersistedState {
    if (!isPlainRecord(savedProfile) || isTelemetryOnlyProfile(savedProfile)) {
      // Why: a new profile starts on Minimal (v2) with no card-style choice, so there is nothing to try or announce.
      this.runtime.load.requestSave()
      return {
        ...state,
        ui: {
          ...state.ui,
          ...NEW_PROFILE_UI_SEEDS,
          ...(this.runtime.serverProfile ? { groupBy: state.ui.groupBy } : {})
        }
      }
    }
    const saved = isPlainRecord(savedProfile.settings) ? savedProfile.settings : undefined
    const missingStyle = typeof saved?.experimentalNewWorktreeCardStyle !== 'boolean'
    const missingV2 = typeof saved?.experimentalWorktreeCardV2 !== 'boolean'
    if (!missingStyle && !missingV2) {
      return state
    }
    this.runtime.load.requestSave()
    return {
      ...state,
      settings: {
        ...state.settings,
        ...(missingStyle ? { experimentalNewWorktreeCardStyle: false } : {}),
        ...(missingV2 ? { experimentalWorktreeCardV2: false } : {})
      }
    }
  }

  /** New profiles start with the rail, Activity Center and Plugins on. Keep missing choices off for existing profiles. */
  keepAppRailAndActivityCenterOffForExistingProfiles(
    state: PersistedState,
    savedProfile: unknown
  ): PersistedState {
    if (!isPlainRecord(savedProfile) || isTelemetryOnlyProfile(savedProfile)) {
      return state
    }
    const saved = isPlainRecord(savedProfile.settings) ? savedProfile.settings : undefined
    const keptOff = APP_RAIL_ROLLOUT_KEYS.filter((key) => typeof saved?.[key] !== 'boolean')
    if (keptOff.length === 0) {
      return state
    }
    this.runtime.load.requestSave()
    const off = Object.fromEntries(keptOff.map((key) => [key, false]))
    return { ...state, settings: { ...state.settings, ...off } }
  }

  /** The sidebar Mobile item starts hidden for new profiles; profiles saved before without a choice keep it shown. */
  keepMobileButtonForExistingProfiles(
    state: PersistedState,
    savedProfile: unknown
  ): PersistedState {
    if (!isPlainRecord(savedProfile) || isTelemetryOnlyProfile(savedProfile)) {
      return state
    }
    const saved = isPlainRecord(savedProfile.settings) ? savedProfile.settings : undefined
    if (typeof saved?.showMobileButton === 'boolean') {
      return state
    }
    this.runtime.load.requestSave()
    return { ...state, settings: { ...state.settings, showMobileButton: true } }
  }

  /** Orca chats follow a deleted workspace on new profiles; saved ones keep the older combined switch's choice. */
  seedDeleteOrcaChatsWithWorkspace(state: PersistedState, savedProfile: unknown): PersistedState {
    const settings = isPlainRecord(savedProfile) ? savedProfile.settings : undefined
    const saved = isPlainRecord(settings) ? settings : undefined
    const combined = saved?.deleteChatHistoryWithWorkspace === true
    if (typeof saved?.deleteOrcaChatsWithWorkspace === 'boolean') {
      const both =
        saved.deleteOrcaChatsWithWorkspace && saved.deleteAgentTranscriptsWithWorkspace === true
      // A combined switch that no longer says "both on" was changed by an older build since.
      if (combined === both) {
        return state
      }
      this.runtime.load.requestSave()
      return {
        ...state,
        settings: {
          ...state.settings,
          deleteOrcaChatsWithWorkspace: combined,
          deleteAgentTranscriptsWithWorkspace: combined
        }
      }
    }
    const fresh = !isPlainRecord(savedProfile) || isTelemetryOnlyProfile(savedProfile)
    this.runtime.load.requestSave()
    return {
      ...state,
      settings: {
        ...state.settings,
        deleteOrcaChatsWithWorkspace: fresh || combined,
        deleteAgentTranscriptsWithWorkspace: combined,
        deleteChatHistoryWithWorkspace: combined
      }
    }
  }

  migrateTelemetry(
    state: PersistedState,
    fileExistedOnLoad: boolean,
    assignOnboardingAgentSurfaceCohort?: () => OnboardingAgentSurfaceCohort
  ): PersistedState {
    return this.seedMilestoneInstallCohort(
      this.migrateTelemetryIdentity(state, fileExistedOnLoad, assignOnboardingAgentSurfaceCohort),
      fileExistedOnLoad
    )
  }

  /** Freeze once so upgraded profiles' first post-release interaction is never counted as activation. */
  private seedMilestoneInstallCohort(
    state: PersistedState,
    fileExistedOnLoad: boolean
  ): PersistedState {
    const telemetry = state.settings?.telemetry
    if (!telemetry || telemetry.protectedMilestones?.installCohort !== undefined) {
      return state
    }
    this.runtime.load.requestSave()
    return {
      ...state,
      settings: {
        ...state.settings,
        telemetry: {
          ...telemetry,
          protectedMilestones: {
            ...telemetry.protectedMilestones,
            installCohort: fileExistedOnLoad ? 'existing' : 'fresh'
          }
        }
      }
    }
  }

  private migrateTelemetryIdentity(
    state: PersistedState,
    fileExistedOnLoad: boolean,
    assignOnboardingAgentSurfaceCohort?: () => OnboardingAgentSurfaceCohort
  ): PersistedState {
    const existing = state.settings?.telemetry
    const installId = existing?.installId
    const validId = isTelemetryInstallId(installId)
    const inherited = parseOnboardingAgentSurfaceCohort(existing?.onboardingAgentSurfaceCohort)
    const resolvedExistedBefore =
      typeof existing?.existedBeforeTelemetryRelease === 'boolean'
        ? existing.existedBeforeTelemetryRelease
        : fileExistedOnLoad
    const savedChoice = typeof existing?.optedIn === 'boolean' || existing?.optedIn === null
    // Absent, not null: a desktop that opens this profile later still applies its own default.
    const leaveUnset =
      !savedChoice && !resolvedExistedBefore && this.runtime.leaveUsageSharingUnset === true
    // Partial telemetry blocks still require migration unless all invariants hold.
    if (
      typeof existing?.existedBeforeTelemetryRelease === 'boolean' &&
      validId &&
      existing.onboardingAgentSurfaceCohort === inherited &&
      (savedChoice || leaveUnset)
    ) {
      return state
    }
    this.runtime.load.requestSave()
    return {
      ...state,
      settings: {
        ...state.settings,
        telemetry: {
          ...existing,
          existedBeforeTelemetryRelease: resolvedExistedBefore,
          // Preserve explicit true, false and null; only absence uses the cohort default.
          ...(savedChoice || leaveUnset ? {} : { optedIn: resolvedExistedBefore ? null : true }),
          installId: validId ? installId : randomUUID(),
          onboardingAgentSurfaceCohort: validId
            ? inherited
            : fileExistedOnLoad
              ? undefined
              : assignOnboardingAgentSurfaceCohort?.()
        }
      }
    }
  }
}
