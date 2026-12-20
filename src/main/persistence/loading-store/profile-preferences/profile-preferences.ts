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

import type { StoreRuntimeState } from '../store-runtime-state'
import { persistGithubCache } from '../github-cache/github-cache-persistence'
import type { WriteSchedulingOperations } from '../profile-writing/write-scheduling'
import { scheduleSave } from '../profile-writing/write-scheduling'
import {
  recordSwitchWrites,
  createSettingsFlushRollback,
  httpsOnlyWriteFor,
  reconcileHttpsOnlyAfterIndeterminate,
  runDurableSettingsWrite,
  settledRuntimePairingHttpsOnly,
  type SwitchWrites
} from './settings-flush-rollback'
import { profileStateWriterFailureOutcome } from '../../profile-state/writer/profile-state-writer-errors'
import { bumpLocalWorktreeScanGeneration } from '../../../workspaces/catalog/local-worktree-scan-generation'

const profilePreferencesContext = Symbol('ProfilePreferences')
type ProfilePreferencesContext = {
  runtime: StoreRuntimeState
  scheduling: WriteSchedulingOperations
  switchWrites: SwitchWrites
}

export class ProfilePreferences {
  readonly [profilePreferencesContext]: ProfilePreferencesContext

  constructor(runtime: StoreRuntimeState, scheduling: WriteSchedulingOperations) {
    this[profilePreferencesContext] = {
      runtime,
      scheduling,
      switchWrites: {}
    }
  }

  getSettings(): GlobalSettings {
    return this[profilePreferencesContext].runtime.state.settings
  }

  getSettledRuntimePairingHttpsOnly(): GlobalSettings['runtimePairingHttpsOnly'] {
    return settledRuntimePairingHttpsOnly(this[profilePreferencesContext].runtime)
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
    const ui = runtime.state.ui
    return updateSettingsOperation(
      {
        state: runtime.state,
        bumpLocalWorktreeScanGeneration,
        removeRetainedBlob: (slot) => runtime.protectedSecrets.removeRetainedBlob(slot),
        scheduleSave: () => {
          recordSwitchWrites(switchWrites, updates)
          scheduleSave(scheduling, ui === runtime.state.ui ? ['settings'] : ['settings', 'ui'])
        },
        notifySettingsChanged: (changed, originWebContentsId) =>
          notifySettingsChanged(this, changed, originWebContentsId)
      },
      updates,
      options
    )
  }

  async updateSettingsAndFlush(
    updates: Partial<GlobalSettings>,
    options: {
      notifyListeners?: boolean
      originWebContentsId?: number
      shouldUpdate?: (current: GlobalSettings) => boolean
    } = {}
  ): Promise<GlobalSettings> {
    const { runtime, switchWrites } = this[profilePreferencesContext]
    let changed: [string, unknown][] = []
    let httpsOnlyWrite: ReturnType<typeof httpsOnlyWriteFor> | undefined
    const enablingRail =
      updates.experimentalAppRail === true && updates.experimentalActivityCenter === true
    const publishLiveChanges = (originWebContentsId?: number): void => {
      if (options.notifyListeners && changed.length) {
        const live = new Map(Object.entries(runtime.state.settings))
        const matches = changed.filter(([key, value]) => Object.is(live.get(key), value))
        if (matches.length) {
          notifySettingsChanged(this, Object.fromEntries(matches), originWebContentsId)
        }
      }
    }
    try {
      await runDurableSettingsWrite(runtime, updates, () => {
        const previous = runtime.state.settings
        if (options.shouldUpdate && !options.shouldUpdate(previous)) {
          return { value: undefined, persist: false }
        }
        const next = this.updateSettings(updates)
        if ('runtimePairingHttpsOnly' in updates) {
          httpsOnlyWrite = httpsOnlyWriteFor(previous, next)
        }
        const previousEntries = new Map(Object.entries(previous))
        const updateKeys = new Set(Object.keys(updates))
        changed = Object.entries(next).filter(
          ([key, value]) => updateKeys.has(key) && !Object.is(previousEntries.get(key), value)
        )
        const rollback = createSettingsFlushRollback(runtime, switchWrites, previous, next, updates)
        // Never let a later unrelated flush persist an unconfirmed choice.
        return {
          value: undefined,
          writtenHostIds: [],
          rollback: () => {
            rollback()
            // A later matching edit looked unchanged against the tentative settings.
            if (enablingRail) {
              try {
                publishLiveChanges()
              } catch (error) {
                console.error('[preferences] Settings rollback listener failed:', error)
              }
            }
          },
          rollbackOnIndeterminate: 'agentCliUpdateMode' in updates || enablingRail
        }
      })
    } catch (error) {
      if (httpsOnlyWrite && profileStateWriterFailureOutcome(error) === 'indeterminate') {
        reconcileHttpsOnlyAfterIndeterminate(runtime, httpsOnlyWrite, (value) =>
          notifySettingsChanged(this, { runtimePairingHttpsOnly: value })
        )
      }
      throw error
    }
    publishLiveChanges(options.originWebContentsId)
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
