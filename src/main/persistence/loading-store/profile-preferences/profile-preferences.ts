import { notifySettingsApplied, type SettingsAppliedListener } from './settings-applied-listeners'
import { flushProfileSettings, type SettingsFlushOptions } from './settings-flush'
import type { OnboardingProgress } from '../../../../shared/orca-profiles/persisted-ui-state-types'
import { normalizeFeatureTipIds } from '../../../../shared/feature-education/feature-tips'
import { DEFAULT_STATUS_BAR_ITEMS } from '../../../../shared/status-bar/status-bar-defaults'
import type { StatusBarItem } from '../../../../shared/ui-chrome/ui-chrome-types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { OnboardingChecklistState } from '../../../../shared/onboarding/onboarding-state-types'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { getDefaultOnboardingState } from '../../../../shared/onboarding/onboarding-defaults'
import type { FeatureInteractionId } from '../../../../shared/feature-education/interactions/feature-interaction-catalog'
import {
  chatUiLaunchTipVariant,
  parseChatUiLaunchTipAudience,
  type ChatUiLaunchTipVariant
} from '../../../../shared/feature-education/chat-ui-launch-tip-audience'
import { updateSettings as updateSettingsOperation } from '../../applying-settings/settings-update'
import { getPersistedUI } from '../../applying-settings/ui-state-read'
import { updatePersistedUI, type UIUpdateOperations } from '../../applying-settings/ui-state-update'
import {
  recordFeatureInteraction as recordFeatureInteractionOperation,
  type FeatureInteractionOperations
} from '../../applying-settings/feature-interaction-recording'

import { pendingAudience, trackAudience, type AudienceRuntime } from './android-audience'
import type { StoreRuntimeState } from '../store-runtime-state'
import { persistGithubCache } from '../github-cache/github-cache-persistence'
import type { WriteSchedulingOperations } from '../profile-writing/write-scheduling'
import { scheduleSave } from '../profile-writing/write-scheduling'
import { recordSwitchWrites, type SwitchWrites } from './settings-flush-rollback'
import { bumpLocalWorktreeScanGeneration } from '../../../workspaces/catalog/local-worktree-scan-generation'

type ProfilePreferencesRuntime = Pick<
  StoreRuntimeState,
  | 'activeViewPreference'
  | 'dataFile'
  | 'githubCacheDirty'
  | 'githubCachePersistedAt'
  | 'githubCacheLegacyFileHash'
  | 'githubCachePersistenceDisabled'
  | 'githubCachePersistTimer'
  | 'githubCacheRetryDelayMs'
  | 'githubCacheWriteListeners'
  | 'profileMaintenancePending'
  | 'quitFlushStarted'
  | 'writesFrozen'
  | keyof AudienceRuntime
  | 'protectedSecrets'
  | 'runDurableMutation'
  | 'settingsAppliedListeners'
  | 'settingsChangeListeners'
  | 'state'
  | 'uiChangeListeners'
>

const profilePreferencesContext = Symbol('ProfilePreferences')
export type ProfilePreferencesContext = {
  runtime: ProfilePreferencesRuntime
  scheduling: WriteSchedulingOperations
  switchWrites: SwitchWrites
  committedHooks?: Pick<
    GlobalSettings,
    'agentHookAdmission' | 'agentStatusHooksEnabled' | 'disabledTuiAgents'
  >
}

export class ProfilePreferences {
  readonly [profilePreferencesContext]: ProfilePreferencesContext

  constructor(runtime: ProfilePreferencesRuntime, scheduling: WriteSchedulingOperations) {
    this[profilePreferencesContext] = { runtime, scheduling, switchWrites: {} }
  }

  getSettings(): GlobalSettings {
    const { runtime, committedHooks } = this[profilePreferencesContext]
    return committedHooks
      ? { ...runtime.state.settings, ...committedHooks }
      : runtime.state.settings
  }

  getPendingAndroidAudienceBaseline() {
    return pendingAudience(this[profilePreferencesContext].runtime)
  }

  onSettingsChanged(
    listener: (
      updates: Partial<GlobalSettings>,
      settings: GlobalSettings,
      originWebContentsId?: number
    ) => void
  ): () => void {
    const listeners = this[profilePreferencesContext].runtime.settingsChangeListeners
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  /** Runs inside every settings write, including those that notify nobody, before its save, and
   *  again when a failed save takes the change back. */
  onSettingsApplied(listener: SettingsAppliedListener): () => void {
    const listeners = this[profilePreferencesContext].runtime.settingsAppliedListeners
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  onUIChanged(listener: (ui: PersistedState['ui']) => void): () => void {
    const listeners = this[profilePreferencesContext].runtime.uiChangeListeners
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  updateSettings(
    updates: Partial<GlobalSettings>,
    options: { notifyListeners?: boolean; originWebContentsId?: number } = {}
  ): GlobalSettings {
    const { runtime, scheduling, switchWrites } = this[profilePreferencesContext]
    const audienceBaseline = runtime.state.settings
    const ui = runtime.state.ui
    const previous = runtime.state.settings
    updateSettingsOperation(
      {
        state: runtime.state,
        bumpLocalWorktreeScanGeneration,
        removeRetainedBlob: (slot) => runtime.protectedSecrets.removeRetainedBlob(slot),
        scheduleSave: () => {
          trackAudience(runtime, audienceBaseline, updates)
          recordSwitchWrites(switchWrites, updates)
          scheduleSave(scheduling, ui === runtime.state.ui ? ['settings'] : ['settings', 'ui'])
        },
        notifySettingsChanged: (changed, originWebContentsId) =>
          notifySettingsChanged(this, changed, originWebContentsId)
      },
      updates,
      options
    )
    notifySettingsApplied(runtime, previous)
    return runtime.state.settings
  }

  updateSettingsAndFlush(
    updates: Partial<GlobalSettings>,
    options: SettingsFlushOptions = {}
  ): Promise<GlobalSettings> {
    return flushProfileSettings(
      this[profilePreferencesContext],
      this,
      updates,
      options,
      (changed, origin) => notifySettingsChanged(this, changed, origin)
    )
  }

  getFeatureTipsSeenIds(): string[] {
    return normalizeFeatureTipIds(
      this[profilePreferencesContext].runtime.state.ui?.featureTipsSeenIds
    )
  }

  isStatusBarItemEnabled(item: StatusBarItem): boolean {
    const items = this[profilePreferencesContext].runtime.state.ui?.statusBarItems
    return (items ?? DEFAULT_STATUS_BAR_ITEMS).includes(item)
  }

  getActivityBarPosition(): PersistedState['ui']['activityBarPosition'] {
    return this[profilePreferencesContext].runtime.state.ui?.activityBarPosition
  }

  getReleaseChannelOverride(): PersistedState['ui']['releaseChannelOverride'] {
    return this[profilePreferencesContext].runtime.state.ui?.releaseChannelOverride
  }

  getOnboardingProgress(): OnboardingProgress {
    return this[profilePreferencesContext].runtime.state.ui ?? {}
  }

  getActivityMarkRecords(): Partial<PersistedState['ui']> {
    return this[profilePreferencesContext].runtime.state.ui ?? {}
  }

  saveStarNagCleanAgentRuns(runs: number): void {
    // Main-only accounting must not broadcast the whole UI snapshot to every window.
    const { runtime, scheduling } = this[profilePreferencesContext]
    runtime.state.ui = { ...runtime.state.ui, starNagCleanAgentRuns: runs }
    scheduleSave(scheduling, ['ui'])
  }

  getUI(): PersistedState['ui'] {
    const { state, activeViewPreference } = this[profilePreferencesContext].runtime
    return getPersistedUI(state, activeViewPreference.get())
  }

  updateUI(updates: Partial<PersistedState['ui']>): void {
    updatePersistedUI(getUIUpdateOperations(this), updates)
  }

  recordFeatureInteraction(id: FeatureInteractionId): PersistedState['ui'] {
    return recordFeatureInteractionOperation(getFeatureInteractionOperations(this), id)
  }

  getOnboarding(): PersistedState['onboarding'] {
    const defaults = getDefaultOnboardingState()
    return {
      ...defaults,
      ...this[profilePreferencesContext].runtime.state.onboarding,
      checklist: {
        ...defaults.checklist,
        ...this[profilePreferencesContext].runtime.state.onboarding?.checklist
      }
    }
  }

  updateOnboarding(
    updates: Partial<Omit<PersistedState['onboarding'], 'checklist'>> & {
      checklist?: Partial<OnboardingChecklistState>
    }
  ): PersistedState['onboarding'] {
    const current = this.getOnboarding()
    const { runtime, scheduling } = this[profilePreferencesContext]
    runtime.state.onboarding = {
      ...current,
      ...updates,
      checklist: {
        ...current.checklist,
        ...updates.checklist
      }
    }
    const ui = runtime.state.ui
    // Why: reopening onboarding restarts the settle wait, so launches before the replay must not count.
    if (
      updates.closedAt === null &&
      ui?.onboardingSettled === false &&
      ui.launchesSinceOnboardingClosed
    ) {
      runtime.state.ui = { ...ui, launchesSinceOnboardingClosed: 0 }
      scheduleSave(scheduling, ['onboarding', 'ui'])
    } else {
      scheduleSave(scheduling, ['onboarding'])
    }
    return this.getOnboarding()
  }

  getChatUiLaunchTipVariant(): ChatUiLaunchTipVariant {
    const { state } = this[profilePreferencesContext].runtime
    return chatUiLaunchTipVariant(parseChatUiLaunchTipAudience(state.chatUiLaunchTipAudience))
  }

  getGitHubCache(): PersistedState['githubCache'] {
    return this[profilePreferencesContext].runtime.state.githubCache
  }

  setGitHubCache(cache: PersistedState['githubCache']): void {
    // Cache polls write a sidecar at flush; scheduling a full profile save here amplifies every poll.
    this[profilePreferencesContext].runtime.state.githubCache = cache
    this[profilePreferencesContext].runtime.githubCacheDirty = true
    persistGithubCache(this[profilePreferencesContext].runtime)
    for (const listener of this[profilePreferencesContext].runtime.githubCacheWriteListeners) {
      listener()
    }
  }

  onGitHubCacheWritten(listener: () => void): () => void {
    const listeners = this[profilePreferencesContext].runtime.githubCacheWriteListeners
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
}

export function notifySettingsChanged(
  owner: ProfilePreferences,
  updates: Partial<GlobalSettings>,
  originWebContentsId?: number
): void {
  for (const listener of owner[profilePreferencesContext].runtime.settingsChangeListeners) {
    listener(updates, owner.getSettings(), originWebContentsId)
  }
}

export function notifyUIChanged(owner: ProfilePreferences): void {
  if (owner[profilePreferencesContext].runtime.uiChangeListeners.size === 0) {
    return
  }
  const ui = owner.getUI()
  for (const listener of owner[profilePreferencesContext].runtime.uiChangeListeners) {
    // State is already applied; a broadcast failure must not fail the update (e.g. the shutdown checkpoint).
    try {
      listener(ui)
    } catch (error) {
      console.error('[preferences] UI change listener failed:', error)
    }
  }
}

export function getUIUpdateOperations(owner: ProfilePreferences): UIUpdateOperations {
  const { runtime, scheduling } = owner[profilePreferencesContext]
  return {
    state: runtime.state,
    removeRetainedBlob: (slot) => runtime.protectedSecrets.removeRetainedBlob(slot),
    setActiveView: (activeView) => runtime.activeViewPreference.set(activeView),
    getUI: () => owner.getUI(),
    scheduleSave: () => scheduleSave(scheduling, ['ui']),
    notifyUIChanged: () => notifyUIChanged(owner)
  }
}

export function getFeatureInteractionOperations(
  owner: ProfilePreferences
): FeatureInteractionOperations {
  const { runtime, scheduling } = owner[profilePreferencesContext]
  return {
    state: runtime.state,
    scheduleSave: (domains) => scheduleSave(scheduling, domains),
    notifyUIChanged: () => notifyUIChanged(owner),
    getUI: () => owner.getUI()
  }
}
