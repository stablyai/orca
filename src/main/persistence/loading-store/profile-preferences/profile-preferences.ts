import {
  hashParkedOpenCodeGoApiKey,
  migrateLegacyOpenCodeGoApiKey,
  type OpenCodeGoApiKeyTarget
} from '../profile-loading/legacy-opencode-go-api-key-migration'
import type { SettingsAppliedListener, SettingsChangedListener } from './settings-listeners'
import { SettingsFlush, type SettingsFlushOptions } from './settings-flush'
import { onlyArrangesPluginPages } from '#shared/ui-chrome/window-chrome-ui-state'
import type { OnboardingProgress } from '#shared/orca-profiles/persisted-ui-state-types'
import { normalizeFeatureTipIds } from '#shared/feature-education/feature-tips'
import { DEFAULT_STATUS_BAR_ITEMS } from '#shared/status-bar/status-bar-defaults'
import type { StatusBarItem } from '#shared/ui-chrome/ui-chrome-types'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { OnboardingChecklistState } from '#shared/onboarding/onboarding-state-types'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import { getDefaultOnboardingState } from '#shared/onboarding/onboarding-defaults'
import type { FeatureInteractionId } from '#shared/feature-education/interactions/feature-interaction-catalog'
import {
  chatUiLaunchTipVariant,
  parseChatUiLaunchTipAudience,
  type ChatUiLaunchTipVariant
} from '#shared/feature-education/chat-ui-launch-tip-audience'
import { BACKGROUND_UI_FIELDS, setsOnly } from '../../profile-save-domains'
import { updateSettings as updateSettingsOperation } from '../../applying-settings/settings-update'
import { getPersistedUI } from '../../applying-settings/ui-state-read'
import { updatePersistedUI, type UIUpdateOperations } from '../../applying-settings/ui-state-update'
import {
  recordFeatureInteraction as recordFeatureInteractionOperation,
  type FeatureInteractionOperations
} from '../../applying-settings/feature-interaction-recording'

import type { StoreRuntimeState } from '../store-runtime-state'
import type { WriteSchedulingOperations } from '../profile-writing/write-scheduling'
import type { PrimaryStateWriteOperations } from '../profile-writing/primary-state-writes'
import { observe } from '../profile-writing/profile-write-listeners'
import { bumpLocalWorktreeScanGeneration } from '../../../workspaces/catalog/local-worktree-scan-generation'

type ProfilePreferencesRuntime = Pick<
  StoreRuntimeState,
  'activeViewPreference' | 'githubCache' | 'protectedSecrets' | 'settingsListeners' | 'state'
>

export class ProfilePreferences {
  private readonly uiListeners = new Set<(ui: PersistedState['ui']) => void>()
  private readonly settingsFlush: SettingsFlush

  constructor(
    private readonly runtime: ProfilePreferencesRuntime,
    private readonly scheduling: WriteSchedulingOperations,
    writes: PrimaryStateWriteOperations
  ) {
    this.settingsFlush = new SettingsFlush(runtime, writes)
  }

  getSettings(): GlobalSettings {
    return this.settingsFlush.confirmedSettings()
  }

  onSettingsChanged(listener: SettingsChangedListener): () => void {
    return this.runtime.settingsListeners.onChanged(listener)
  }

  /** Retain the legacy settings key until migration to the main-owned store succeeds. */
  async migrateLegacyOpenCodeGoApiKey(target: OpenCodeGoApiKeyTarget): Promise<void> {
    const { runtime, scheduling } = this
    const parkedHash = hashParkedOpenCodeGoApiKey(runtime.protectedSecrets)
    if (!parkedHash || runtime.state.settings.legacyOpencodeGoApiKeySupersededHash === parkedHash) {
      return
    }
    const outcome = await migrateLegacyOpenCodeGoApiKey(runtime.protectedSecrets, target)
    if (outcome === 'superseded') {
      runtime.state.settings = {
        ...runtime.state.settings,
        legacyOpencodeGoApiKeySupersededHash: parkedHash
      }
    }
    if (outcome !== 'retained') {
      scheduling.scheduleSave(['settings'])
    }
  }

  /** Runs inside every settings write, including those that notify nobody, before its save, and
   *  again when a failed save takes the change back. */
  onSettingsApplied(listener: SettingsAppliedListener): () => void {
    return this.runtime.settingsListeners.onApplied(listener)
  }

  onUIChanged(listener: (ui: PersistedState['ui']) => void): () => void {
    return observe(this.uiListeners, listener)
  }

  updateSettings(
    updates: Partial<GlobalSettings>,
    options: { notifyListeners?: boolean; originWebContentsId?: number } = {}
  ): GlobalSettings {
    return this.applySettings(updates, options, (changed, origin) =>
      this.notifySettingsChanged(changed, origin)
    )
  }

  private applySettings(
    updates: Partial<GlobalSettings>,
    options: { notifyListeners?: boolean; originWebContentsId?: number },
    notifySettingsChanged: (changed: Partial<GlobalSettings>, origin?: number) => void
  ): GlobalSettings {
    const { runtime, scheduling } = this
    const ui = runtime.state.ui
    const previous = runtime.state.settings
    updateSettingsOperation(
      {
        state: runtime.state,
        bumpLocalWorktreeScanGeneration,
        removeRetainedBlob: (slot) => runtime.protectedSecrets.removeRetainedBlob(slot),
        scheduleSave: () => {
          this.settingsFlush.recordWrite(updates)
          const domains = ui === runtime.state.ui ? ['settings'] : ['settings', 'ui']
          // Turning usage sharing on or off is a choice; the counters beside it are not.
          const background =
            Object.keys(updates).every((key) => key === 'telemetry') &&
            previous.telemetry?.optedIn === runtime.state.settings.telemetry?.optedIn
          scheduling.scheduleSave(domains, undefined, undefined, { background })
        },
        notifySettingsChanged
      },
      updates,
      options
    )
    runtime.settingsListeners.settingsApplied(previous, runtime.state.settings)
    return runtime.state.settings
  }

  updateSettingsAndFlush(
    updates: Partial<GlobalSettings>,
    options: SettingsFlushOptions = {}
  ): Promise<GlobalSettings> {
    return this.settingsFlush.flush(
      updates,
      options,
      (changes, capture) => this.applySettings(changes, { notifyListeners: true }, capture),
      (changed, origin) => this.notifySettingsChanged(changed, origin)
    )
  }

  getFeatureTipsSeenIds(): string[] {
    return normalizeFeatureTipIds(this.runtime.state.ui?.featureTipsSeenIds)
  }

  isStatusBarItemEnabled(item: StatusBarItem): boolean {
    const items = this.runtime.state.ui?.statusBarItems
    return (items ?? DEFAULT_STATUS_BAR_ITEMS).includes(item)
  }

  getActivityBarPosition(): PersistedState['ui']['activityBarPosition'] {
    return this.runtime.state.ui?.activityBarPosition
  }

  getBrowserDefaultUrl(): PersistedState['ui']['browserDefaultUrl'] {
    return this.runtime.state.ui?.browserDefaultUrl
  }

  getReleaseChannelOverride(): PersistedState['ui']['releaseChannelOverride'] {
    return this.runtime.state.ui?.releaseChannelOverride
  }

  getOnboardingProgress(): OnboardingProgress {
    return this.runtime.state.ui ?? {}
  }

  getActivityMarkRecords(): Partial<PersistedState['ui']> {
    return this.runtime.state.ui ?? {}
  }

  saveStarNagCleanAgentRuns(runs: number): void {
    // Main-only accounting must not broadcast the whole UI snapshot to every window.
    const { runtime, scheduling } = this
    runtime.state.ui = { ...runtime.state.ui, starNagCleanAgentRuns: runs }
    scheduling.scheduleSave(['ui'], undefined, undefined, { background: true })
  }

  getUI(): PersistedState['ui'] {
    const { state, activeViewPreference } = this.runtime
    return getPersistedUI(state, activeViewPreference.get())
  }

  /** Returns the raw persisted UI record without scanning or normalizing unrelated fields. */
  getRawUI(): Partial<PersistedState['ui']> {
    return this.runtime.state.ui ?? {}
  }

  updateUI(updates: Partial<PersistedState['ui']>): void {
    updatePersistedUI(this.getUIUpdateOperations(updates), updates)
  }

  recordFeatureInteraction(id: FeatureInteractionId): PersistedState['ui'] {
    return recordFeatureInteractionOperation(this.getFeatureInteractionOperations(), id)
  }

  getOnboarding(): PersistedState['onboarding'] {
    const defaults = getDefaultOnboardingState()
    return {
      ...defaults,
      ...this.runtime.state.onboarding,
      checklist: {
        ...defaults.checklist,
        ...this.runtime.state.onboarding?.checklist
      }
    }
  }

  updateOnboarding(
    updates: Partial<Omit<PersistedState['onboarding'], 'checklist'>> & {
      checklist?: Partial<OnboardingChecklistState>
    }
  ): PersistedState['onboarding'] {
    const current = this.getOnboarding()
    const { runtime, scheduling } = this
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
      scheduling.scheduleSave(['onboarding', 'ui'])
    } else {
      scheduling.scheduleSave(['onboarding'])
    }
    return this.getOnboarding()
  }

  getChatUiLaunchTipVariant(): ChatUiLaunchTipVariant {
    const { state } = this.runtime
    return chatUiLaunchTipVariant(parseChatUiLaunchTipAudience(state.chatUiLaunchTipAudience))
  }

  getGitHubCache(): PersistedState['githubCache'] {
    return this.runtime.state.githubCache
  }

  setGitHubCache(cache: PersistedState['githubCache']): void {
    // Cache polls write a sidecar at flush; scheduling a full profile save here amplifies every poll.
    this.runtime.state.githubCache = cache
    this.runtime.githubCache.recordWrite()
  }

  onGitHubCacheWritten(listener: () => void): () => void {
    return this.runtime.githubCache.onWritten(listener)
  }

  private notifySettingsChanged(
    updates: Partial<GlobalSettings>,
    originWebContentsId?: number
  ): void {
    this.runtime.settingsListeners.settingsChanged(
      updates,
      () => this.getSettings(),
      originWebContentsId
    )
  }

  private notifyUIChanged(): void {
    if (this.uiListeners.size === 0) {
      return
    }
    const ui = this.getUI()
    for (const listener of this.uiListeners) {
      // State is already applied; a broadcast failure must not fail the update (e.g. the shutdown checkpoint).
      try {
        listener(ui)
      } catch (error) {
        console.error('[preferences] UI change listener failed:', error)
      }
    }
  }

  private getUIUpdateOperations(updates: Partial<PersistedState['ui']>): UIUpdateOperations {
    const { runtime, scheduling } = this
    // A page icon move must not make every listener rebuild the project catalog.
    const quiet = onlyArrangesPluginPages(runtime.state.ui ?? {}, updates)
    return {
      state: runtime.state,
      removeRetainedBlob: (slot) => runtime.protectedSecrets.removeRetainedBlob(slot),
      setActiveView: (activeView) => runtime.activeViewPreference.set(activeView),
      getUI: () => this.getUI(),
      scheduleSave: () =>
        scheduling.scheduleSave(['ui'], undefined, undefined, {
          background: setsOnly(BACKGROUND_UI_FIELDS, updates)
        }),
      notifyUIChanged: () => {
        if (!quiet) {
          this.notifyUIChanged()
        }
      }
    }
  }

  private getFeatureInteractionOperations(): FeatureInteractionOperations {
    const { runtime, scheduling } = this
    return {
      state: runtime.state,
      scheduleSave: (domains) =>
        scheduling.scheduleSave(domains, undefined, undefined, { background: true }),
      notifyUIChanged: () => this.notifyUIChanged(),
      getUI: () => this.getUI()
    }
  }
}
