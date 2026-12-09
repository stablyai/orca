import { rollbackSettings } from './rollback-settings'
import { profileStateWriterFailureOutcome } from '../../profile-state/writer/profile-state-writer-errors'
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
import {
  updateSettings as updateSettingsOperation,
  type SettingsMutationOperations
} from '../../applying-settings/settings-update'
import { getPersistedUI } from '../../applying-settings/ui-state-read'
import { updatePersistedUI, type UIUpdateOperations } from '../../applying-settings/ui-state-update'
import {
  recordFeatureInteraction as recordFeatureInteractionOperation,
  type FeatureInteractionOperations
} from '../../applying-settings/feature-interaction-recording'

import type { StoreRuntimeState } from '../store-runtime-state'
import { persistGithubCache } from '../github-cache/github-cache-persistence'
import type { WriteSchedulingOperations } from '../profile-writing/write-scheduling'
import { scheduleSave } from '../profile-writing/write-scheduling'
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
  | 'githubCacheRows'
  | 'githubCacheWriteListeners'
  | 'profileMaintenancePending'
  | 'quitFlushStarted'
  | 'writesFrozen'
  | 'protectedSecrets'
  | 'runDurableMutation'
  | 'settingsChangeListeners'
  | 'state'
  | 'uiChangeListeners'
>

const profilePreferencesContext = Symbol('ProfilePreferences')
type ProfilePreferencesContext = {
  runtime: ProfilePreferencesRuntime
  scheduling: WriteSchedulingOperations
}

export class ProfilePreferences {
  readonly [profilePreferencesContext]: ProfilePreferencesContext

  constructor(runtime: ProfilePreferencesRuntime, scheduling: WriteSchedulingOperations) {
    this[profilePreferencesContext] = { runtime, scheduling }
  }

  getSettings(): GlobalSettings {
    return this[profilePreferencesContext].runtime.state.settings
  }

  onSettingsChanged(
    listener: (
      updates: Partial<GlobalSettings>,
      settings: GlobalSettings,
      originWebContentsId?: number
    ) => void
  ): () => void {
    this[profilePreferencesContext].runtime.settingsChangeListeners.add(listener)
    return () => {
      this[profilePreferencesContext].runtime.settingsChangeListeners.delete(listener)
    }
  }

  onUIChanged(listener: (ui: PersistedState['ui']) => void): () => void {
    this[profilePreferencesContext].runtime.uiChangeListeners.add(listener)
    return () => {
      this[profilePreferencesContext].runtime.uiChangeListeners.delete(listener)
    }
  }

  updateSettings(
    updates: Partial<GlobalSettings>,
    options: { notifyListeners?: boolean; originWebContentsId?: number } = {}
  ): GlobalSettings {
    return updateSettingsOperation(getSettingsMutationOperations(this), updates, options)
  }

  async updateSettingsAndFlush(
    patch: Partial<GlobalSettings> | ((current: GlobalSettings) => Partial<GlobalSettings>),
    options: { notifyListeners?: boolean; originWebContentsId?: number } = {}
  ): Promise<GlobalSettings> {
    const { runtime } = this[profilePreferencesContext]
    let changedUpdates: Partial<GlobalSettings> = {}
    let reconcilePush = false
    const write = runtime.runDurableMutation<{ error: unknown } | undefined>(() => {
      const previous = runtime.state.settings
      let updates: Partial<GlobalSettings>
      try {
        updates = typeof patch === 'function' ? patch(previous) : patch
      } catch (error) {
        // A rejected patch has not touched state and must not freeze the writer.
        return { value: { error }, persist: false }
      }
      reconcilePush = options.notifyListeners === true && 'mobilePushMode' in updates
      const next = this.updateSettings(updates)
      const previousEntries = new Map(Object.entries(previous))
      const updateKeys = new Set(Object.keys(updates))
      changedUpdates = Object.fromEntries(
        Object.entries(next).filter(
          ([key, value]) => updateKeys.has(key) && !Object.is(previousEntries.get(key), value)
        )
      )
      return {
        value: undefined,
        rollback: () => rollbackSettings(runtime.state, previous, next, updateKeys)
      }
    })
    try {
      const rejected = await write
      if (rejected) {
        throw rejected.error
      }
    } catch (error) {
      // An indeterminate write retains the admitted settings. Delivery must follow that state.
      if (reconcilePush) {
        const current = this.getSettings()
        const retained =
          profileStateWriterFailureOutcome(error) === 'indeterminate'
            ? Object.fromEntries(
                Object.entries(current).filter(([key]) => Object.hasOwn(changedUpdates, key))
              )
            : {}
        const updates = { ...retained, mobilePushMode: current.mobilePushMode }
        for (const listener of runtime.settingsChangeListeners) {
          try {
            listener(updates, current, options.originWebContentsId)
          } catch (listenerError) {
            console.error('[preferences] Settings reconciliation listener failed:', listenerError)
          }
        }
      }
      throw error
    }
    if (reconcilePush) {
      changedUpdates.mobilePushMode = this.getSettings().mobilePushMode
    }
    if (options.notifyListeners && Object.keys(changedUpdates).length > 0) {
      notifySettingsChanged(this, changedUpdates, options.originWebContentsId)
    }
    return this.getSettings()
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

  getReleaseChannelOverride(): PersistedState['ui']['releaseChannelOverride'] {
    return this[profilePreferencesContext].runtime.state.ui?.releaseChannelOverride
  }

  getUI(): PersistedState['ui'] {
    return getPersistedUI(
      this[profilePreferencesContext].runtime.state,
      this[profilePreferencesContext].runtime.activeViewPreference.get()
    )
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
    this[profilePreferencesContext].runtime.state.onboarding = {
      ...current,
      ...updates,
      checklist: {
        ...current.checklist,
        ...updates.checklist
      }
    }
    scheduleSave(this[profilePreferencesContext].scheduling, ['onboarding'])
    return this.getOnboarding()
  }

  getChatUiLaunchTipVariant(): ChatUiLaunchTipVariant {
    return chatUiLaunchTipVariant(
      parseChatUiLaunchTipAudience(
        this[profilePreferencesContext].runtime.state.chatUiLaunchTipAudience
      )
    )
  }

  getGitHubCache(): PersistedState['githubCache'] {
    return this[profilePreferencesContext].runtime.state.githubCache
  }

  setGitHubCache(cache: PersistedState['githubCache']): void {
    // Cache polls write a sidecar at flush; scheduling a full profile save here amplifies every poll.
    this[profilePreferencesContext].runtime.state.githubCache = cache
    this[profilePreferencesContext].runtime.githubCacheDirty = true
    persistGithubCache(this[profilePreferencesContext].runtime, 'routine')
    for (const listener of this[profilePreferencesContext].runtime.githubCacheWriteListeners) {
      listener()
    }
  }

  onGitHubCacheWritten(listener: () => void): () => void {
    this[profilePreferencesContext].runtime.githubCacheWriteListeners.add(listener)
    return () => {
      this[profilePreferencesContext].runtime.githubCacheWriteListeners.delete(listener)
    }
  }
}

export function notifySettingsChanged(
  owner: ProfilePreferences,
  updates: Partial<GlobalSettings>,
  originWebContentsId?: number
): void {
  for (const listener of owner[profilePreferencesContext].runtime.settingsChangeListeners) {
    listener(updates, owner[profilePreferencesContext].runtime.state.settings, originWebContentsId)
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

export function getSettingsMutationOperations(
  owner: ProfilePreferences
): SettingsMutationOperations {
  return {
    state: owner[profilePreferencesContext].runtime.state,
    bumpLocalWorktreeScanGeneration,
    removeRetainedBlob: (slot) =>
      owner[profilePreferencesContext].runtime.protectedSecrets.removeRetainedBlob(slot),
    scheduleSave: () => scheduleSave(owner[profilePreferencesContext].scheduling, ['settings']),
    notifySettingsChanged: (updates, originWebContentsId) =>
      notifySettingsChanged(owner, updates, originWebContentsId)
  }
}

export function getUIUpdateOperations(owner: ProfilePreferences): UIUpdateOperations {
  return {
    state: owner[profilePreferencesContext].runtime.state,
    removeRetainedBlob: (slot) =>
      owner[profilePreferencesContext].runtime.protectedSecrets.removeRetainedBlob(slot),
    setActiveView: (activeView) =>
      owner[profilePreferencesContext].runtime.activeViewPreference.set(activeView),
    getUI: () => owner.getUI(),
    scheduleSave: () => scheduleSave(owner[profilePreferencesContext].scheduling, ['ui']),
    notifyUIChanged: () => notifyUIChanged(owner)
  }
}

export function getFeatureInteractionOperations(
  owner: ProfilePreferences
): FeatureInteractionOperations {
  return {
    state: owner[profilePreferencesContext].runtime.state,
    scheduleSave: (domains) => scheduleSave(owner[profilePreferencesContext].scheduling, domains),
    notifyUIChanged: () => notifyUIChanged(owner),
    getUI: () => owner.getUI()
  }
}
