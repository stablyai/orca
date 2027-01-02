import {
  appRailRefreshVersion,
  mergeAppRailSettings,
  refreshAppRailSettings,
  trackAppRailSettingsWrite
} from '../ui/app-rail-preview-preferences'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import type { StateCreator } from 'zustand'
import type { AppState, AppStoreSet } from '../../types'
import { runtimeStatusSubscriptionsFor } from '../runtime-status/views/runtime-status-subscriptions'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { toast } from 'sonner'
import {
  clearRuntimeCompatibilityCache,
  markRuntimeEnvironmentCompatible
} from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { unwrapRuntimeRpcResult } from '@/runtime/rpc/calls/runtime-rpc-result'
import { assertRuntimeStatusCompatible } from '@/runtime/rpc/compatibility/runtime-protocol-compat'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { createSettingsSearchState, type SettingsSearchState } from './settings-search-state'
import {
  hasCompleteRuntimeStatusCoverage,
  isRuntimeCatalogListingStale
} from '../runtime-status/runtime-status-hydration'
import { bumpProviderRuntimeSessionGeneration } from '@/runtime/hosts/observations/provider-runtime-context'
import { translate } from '@/i18n/i18n'
import { normalizeSettingsUpdates } from './normalize-settings-updates'
import {
  loadWorktreeVisibilityDefaults,
  type WorktreeVisibilityDefaultsByHost
} from './worktree-visibility-owner-settings'
import * as ownerHydration from './settings-owner-hydration-publication'
import {
  persistVisibilityAwareSettings,
  saveWorktreeVisibilityDefaults
} from './worktree-visibility-settings-write'
import {
  getSettingsFocusedExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../shared/execution-host/execution-host'

export type SettingsSlice = SettingsSearchState & {
  settings: GlobalSettings | null
  worktreeVisibilityDefaultsByHost: WorktreeVisibilityDefaultsByHost
  worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId: string | null
  worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId: string | null
  fetchSettings: (options?: ownerHydration.FetchSettingsOptions) => Promise<void>
  awaitOwnerWorktreeVisibilityDefaultsHydration: () => Promise<void>
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void>
  updateSettingsOrThrow: (
    updates: Partial<GlobalSettings>,
    onAcknowledged?: (settings: GlobalSettings) => void
  ) => Promise<void>
  loadWorktreeVisibilityDefaults: ReturnType<typeof loadWorktreeVisibilityDefaults>
  saveWorktreeVisibilityDefaults: ReturnType<typeof saveWorktreeVisibilityDefaults>
  removeForgottenWebEnvironment: (
    environmentId: string,
    clearDefault: boolean,
    remove: () => boolean
  ) => Promise<boolean>
  setActiveRuntimeEnvironmentPreference: (environmentId: string | null) => Promise<boolean>
}

function normalizeRuntimeEnvironmentId(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

async function persistSettingsUpdates(
  set: AppStoreSet,
  updates: Partial<GlobalSettings>,
  get: () => AppState,
  shouldPublish: ownerHydration.SettingsPublicationFence,
  onAcknowledged?: (settings: GlobalSettings) => void
): Promise<void> {
  const state = get()
  const { settings: currentSettings, appRailPreview } = state
  const normalizedUpdates = normalizeSettingsUpdates(updates, currentSettings)
  const write = persistVisibilityAwareSettings({
    normalizedUpdates,
    currentSettings,
    supportedRuntimeEnvironmentId: state.worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId,
    sourceDefaultsSupportedRuntimeEnvironmentId:
      state.worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId,
    shouldPublish,
    onAcknowledged,
    set
  })
  if (updates.experimentalAppRail === true && updates.experimentalActivityCenter === true) {
    let published = false
    try {
      published = await write
    } finally {
      if (!published) {
        await refreshAppRailSettings(set, get)
      }
    }
    return
  }
  const done = write.then(() => undefined)
  return appRailPreview ? trackAppRailSettingsWrite(set, appRailPreview, updates, done) : done
}

async function verifyRuntimeEnvironmentReachable(environmentId: string | null): Promise<void> {
  if (!environmentId) {
    return
  }
  const response = await window.api.runtimeEnvironments.getStatus({
    selector: environmentId,
    timeoutMs: 15_000,
    force: true
  })
  const status = unwrapRuntimeRpcResult<RuntimeStatus>(response)
  assertRuntimeStatusCompatible(status, environmentId)
  // Switch already proved compatibility; avoid the heavier generic RPC re-probe during hydration.
  markRuntimeEnvironmentCompatible(environmentId, status)
}

export const createSettingsSlice: StateCreator<AppState, [], [], SettingsSlice> = (
  set,
  get,
  store
) => ({
  settings: null,
  worktreeVisibilityDefaultsByHost: {},
  worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId: null,
  worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId: null,
  ...createSettingsSearchState((state) => set(state)),

  fetchSettings: async (options) => {
    await ownerHydration.fetchSettingsWithOwnerHydration({ options, set, get })
    const { runtimeEnvironmentCatalogHydrated, runtimeEnvironments } = get()
    // Probe all hosts only for incomplete/stale coverage; a recorded null still counts as checked.
    if (
      !runtimeEnvironmentCatalogHydrated ||
      !hasCompleteRuntimeStatusCoverage(
        runtimeEnvironments,
        runtimeStatusSubscriptionsFor(store).readStatuses()
      ) ||
      // Why: coverage is blind to catalog edits from another client or the orca CLI.
      isRuntimeCatalogListingStale()
    ) {
      void get().hydrateRuntimeEnvironmentStatuses()
    }
  },

  awaitOwnerWorktreeVisibilityDefaultsHydration: () =>
    ownerHydration.awaitOwnerWorktreeVisibilityDefaultsHydration(get),

  updateSettings: async (updates) => {
    try {
      await get().updateSettingsOrThrow(updates)
    } catch (err) {
      console.error('Failed to update settings:', err)
    }
  },

  updateSettingsOrThrow: async (updates, onAcknowledged) => {
    const shouldPublish = ownerHydration.createSettingsPublicationFence(
      'activeRuntimeEnvironmentId' in updates || 'worktreeVisibilityDefaults' in updates
    )
    const visibilityOwnerHostId = getSettingsFocusedExecutionHostId(get().settings)
    await persistSettingsUpdates(set, updates, get, shouldPublish, onAcknowledged)
    if ('worktreeVisibilityDefaults' in updates) {
      await get().fetchAllWorktrees({ visibilityOwnerHostId })
    }
  },

  loadWorktreeVisibilityDefaults: loadWorktreeVisibilityDefaults(set, get),
  saveWorktreeVisibilityDefaults: saveWorktreeVisibilityDefaults(set, get),

  // A forgotten server has no remote visibility owner or projects to reload.
  removeForgottenWebEnvironment: async (environmentId, clearDefault, remove) => {
    const readPreference = window.api.settings.getWebDefaultRemovalState
    if (!readPreference || !isPairedWebClientWindow()) {
      return false
    }
    const disposition = () => {
      const selected = get().settings?.activeRuntimeEnvironmentId
      const saved = readPreference(environmentId)
      if (!clearDefault) {
        return selected === environmentId || saved === 'default' ? 'changed' : 'remove'
      }
      if (selected === null && saved === 'cleared') {
        return 'remove'
      }
      return selected === environmentId ? saved : 'changed'
    }
    const stored = clearDefault ? window.api.settings.getSync() : null
    const decision = disposition()
    if (decision === 'changed' || (clearDefault && !stored)) {
      return false
    }
    if (decision === 'remove') {
      return remove()
    }

    // Clearing the default supersedes a switch still being checked.
    ownerHydration.createDefaultHostChangeFence()
    const shouldPublish = ownerHydration.createSettingsPublicationFence(true)
    const local =
      decision === 'default'
        ? await window.api.settings.setActiveRuntimeEnvironmentPreference({ environmentId: null })
        : stored

    const { settings, worktreeVisibilityDefaultsByHost } = get()
    if (!settings || !local || disposition() !== 'cleared' || !shouldPublish()) {
      return false
    }
    const defaults = local.worktreeVisibilityDefaults ?? { external: 'hide' }
    bumpProviderRuntimeSessionGeneration()
    set({
      settings: {
        ...settings,
        activeRuntimeEnvironmentId: null,
        worktreeVisibilityDefaults: defaults
      },
      worktreeVisibilityDefaultsByHost: {
        ...worktreeVisibilityDefaultsByHost,
        [LOCAL_EXECUTION_HOST_ID]: defaults
      }
    })
    return remove()
  },

  setActiveRuntimeEnvironmentPreference: async (environmentId) => {
    const nextId = normalizeRuntimeEnvironmentId(environmentId)
    const isLatestChoice = ownerHydration.createDefaultHostChangeFence()
    await ownerHydration.awaitDefaultHostWrite()
    const previousId = normalizeRuntimeEnvironmentId(get().settings?.activeRuntimeEnvironmentId)
    if (previousId === nextId) {
      return true
    }
    try {
      clearRuntimeCompatibilityCache(nextId)
      await verifyRuntimeEnvironmentReachable(nextId)
      if (!isLatestChoice()) {
        return false
      }
      const railVersion = appRailRefreshVersion(get)
      const nextSettings = await ownerHydration.trackDefaultHostWrite(
        window.api.settings.setActiveRuntimeEnvironmentPreference({ environmentId: nextId })
      )
      bumpProviderRuntimeSessionGeneration()
      // Why: this is a focus change, so keep other host state while hydrating only the new owner's default.
      const focusedSettings =
        (nextSettings as GlobalSettings | undefined) ??
        (get().settings ? { ...get().settings!, activeRuntimeEnvironmentId: nextId } : null)
      if (focusedSettings) {
        const current = get().settings
        const settings =
          current && railVersion !== appRailRefreshVersion(get)
            ? mergeAppRailSettings(focusedSettings, current)
            : focusedSettings
        // Publish the saved choice before the slow owner read, so saves made meanwhile build on it.
        const { worktreeVisibilityDefaults: _local, ...withoutDefaults } = settings
        set({ settings: nextId ? withoutDefaults : settings })
        await ownerHydration.startOwnerWorktreeVisibilityDefaultsHydration({
          settings,
          deferPublication: false,
          shouldPublish: ownerHydration.createOwnerSettingsHydrationFence(),
          set,
          get
        })
      } else {
        set({ settings: null })
      }
      // Hydrate only the newly focused host’s catalog; downstream host merges preserve other hosts.
      await get().fetchRepos({ runtimeEnvironmentId: nextId })
      await get().fetchAllWorktrees()
      await get().fetchWorktreeLineage()
      await get().fetchBrowserSessionProfiles()
      return isLatestChoice()
    } catch (err) {
      console.error('Failed to switch runtime environment:', err)
      toast.error(translate('auto.store.slices.settings.e12dab333b', 'Failed to switch servers'), {
        description: readIpcErrorDetail(err) ?? (err instanceof Error ? undefined : String(err))
      })
      return false
    }
  }
})
