import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { defaultScopeHost } from '@/runtime/hosts/selection/default-creation-host'
import { emitProviderAccountOrderChanged } from '@/lib/provider-account-order-window-event'
import { structuralValuesEqualInOrder } from '../../../../../shared/collections/structural-value-equality'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { WorktreeVisibilityDefaults } from '../../../../../shared/repository/repo-types'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { AppState } from '../../types'
import type { SettingsStateSetter } from './settings-owner-hydration-publication'

// Issue-order guard so a superseded HTTPS-only reply cannot overwrite a newer toggle.
let latestRuntimePairingHttpsOnlyWrite = 0

function writeRuntimeWorktreeVisibilityDefaults(
  target: Extract<RuntimeClientTarget, { kind: 'environment' }>,
  worktreeVisibilityDefaults: WorktreeVisibilityDefaults | undefined
) {
  return callRuntimeRpc<{ settings: Partial<GlobalSettings> }>(
    target,
    'settings.update',
    { worktreeVisibilityDefaults },
    { timeoutMs: 15_000 }
  )
}

export function saveWorktreeVisibilityDefaults(set: SettingsStateSetter, get: () => AppState) {
  return async (
    owner: RuntimeClientTarget,
    defaults: WorktreeVisibilityDefaults
  ): Promise<void> => {
    const ownerHostId = getRuntimeTargetHostId(owner)
    const settings =
      owner.kind === 'environment'
        ? (await writeRuntimeWorktreeVisibilityDefaults(owner, defaults)).settings
        : await window.api.settings.set({ worktreeVisibilityDefaults: defaults })
    const saved = settings.worktreeVisibilityDefaults
    if (!saved) {
      throw new Error('Host did not save worktree visibility defaults.')
    }
    set((state) => ({
      worktreeVisibilityDefaultsByHost: {
        ...state.worktreeVisibilityDefaultsByHost,
        [ownerHostId]: saved
      }
    }))
    await get().fetchAllWorktrees({ visibilityOwnerHostId: ownerHostId })
  }
}

async function writeLocalSettings(updates: Partial<GlobalSettings>) {
  const settings = await window.api.settings.set(updates)
  if ('providerAccountOrder' in updates) {
    emitProviderAccountOrderChanged(LOCAL_EXECUTION_HOST_ID)
  }
  return settings
}

// Settings writes echo the whole object. A cloned account list would reload every model catalog.
function keepUnchangedSettings(
  current: GlobalSettings | null,
  saved: GlobalSettings,
  updates: Partial<GlobalSettings>
): GlobalSettings {
  if (!current || current === saved) {
    return saved
  }
  const next = { ...saved }
  const fields: Record<string, unknown> = next
  const previous: Record<string, unknown> = current
  for (const key of Object.keys(fields)) {
    const value = fields[key]
    if (!value || typeof value !== 'object' || Object.hasOwn(updates, key)) {
      continue
    }
    if (structuralValuesEqualInOrder(previous[key], value)) {
      fields[key] = previous[key]
    }
  }
  return next
}

export async function persistVisibilityAwareSettings(args: {
  normalizedUpdates: Partial<GlobalSettings>
  currentSettings: GlobalSettings | null
  supportedRuntimeEnvironmentId: string | null
  sourceDefaultsSupportedRuntimeEnvironmentId?: string | null
  shouldPublish?: () => boolean
  onAcknowledged?: (settings: GlobalSettings) => void
  set: (updater: (state: AppState) => Partial<AppState>) => void
}): Promise<void> {
  const {
    normalizedUpdates,
    currentSettings,
    supportedRuntimeEnvironmentId,
    sourceDefaultsSupportedRuntimeEnvironmentId = null,
    shouldPublish = () => true,
    onAcknowledged,
    set
  } = args
  // Why: the write lands on the default scope host whose defaults the store mirrors.
  const target = defaultScopeHost(currentSettings)
  if ('worktreeVisibilityDefaults' in normalizedUpdates && target.kind === 'environment') {
    const { worktreeVisibilityDefaults, ...localUpdates } = normalizedUpdates
    if (target.environmentId !== supportedRuntimeEnvironmentId) {
      throw new Error('Update this server to configure visibility defaults.')
    }
    if (
      worktreeVisibilityDefaults &&
      target.environmentId !== sourceDefaultsSupportedRuntimeEnvironmentId &&
      ('customSources' in worktreeVisibilityDefaults ||
        'sourcePreferences' in worktreeVisibilityDefaults)
    ) {
      throw new Error('Update this server to configure source defaults.')
    }
    const localSettings =
      Object.keys(localUpdates).length > 0
        ? await writeLocalSettings(localUpdates)
        : currentSettings
    let nextSettings = localSettings
    if (target.environmentId === supportedRuntimeEnvironmentId) {
      let result: { settings: Partial<GlobalSettings> }
      try {
        result = await writeRuntimeWorktreeVisibilityDefaults(target, worktreeVisibilityDefaults)
      } catch (error) {
        if (localSettings && shouldPublish()) {
          set((state) => {
            const currentTarget = defaultScopeHost(state.settings)
            const stillFocused =
              currentTarget.kind === 'environment' &&
              currentTarget.environmentId === target.environmentId
            const defaults =
              state.worktreeVisibilityDefaultsByHost[
                toRuntimeExecutionHostId(target.environmentId)
              ] ?? currentSettings?.worktreeVisibilityDefaults
            return {
              settings:
                stillFocused && defaults
                  ? { ...localSettings, worktreeVisibilityDefaults: defaults }
                  : state.settings
            }
          })
        }
        throw error
      }
      nextSettings = {
        ...localSettings,
        worktreeVisibilityDefaults: result.settings.worktreeVisibilityDefaults
      } as GlobalSettings
    }
    if (nextSettings) {
      onAcknowledged?.(nextSettings)
    }
    if (!shouldPublish()) {
      return
    }
    set((state) => {
      const currentTarget = defaultScopeHost(state.settings)
      const stillFocused =
        currentTarget.kind === 'environment' && currentTarget.environmentId === target.environmentId
      return {
        settings: stillFocused ? nextSettings : state.settings,
        worktreeVisibilityDefaultsByHost:
          target.environmentId === supportedRuntimeEnvironmentId &&
          nextSettings?.worktreeVisibilityDefaults
            ? {
                ...state.worktreeVisibilityDefaultsByHost,
                [toRuntimeExecutionHostId(target.environmentId)]:
                  nextSettings.worktreeVisibilityDefaults
              }
            : state.worktreeVisibilityDefaultsByHost
      }
    })
    return
  }
  const httpsOnlyGeneration =
    'runtimePairingHttpsOnly' in normalizedUpdates ? ++latestRuntimePairingHttpsOnlyWrite : null
  const nextSettings = await writeLocalSettings(normalizedUpdates)
  onAcknowledged?.(nextSettings)
  if (!shouldPublish()) {
    // Why: main already committed this policy, so a fenced-out reply must still reconcile it here.
    if (
      httpsOnlyGeneration !== null &&
      httpsOnlyGeneration === latestRuntimePairingHttpsOnlyWrite &&
      nextSettings
    ) {
      const committedHttpsOnly = nextSettings.runtimePairingHttpsOnly
      set((state) =>
        state.settings
          ? { settings: { ...state.settings, runtimePairingHttpsOnly: committedHttpsOnly } }
          : state
      )
    }
    return
  }
  set((state) => ({
    settings: (() => {
      const persisted = nextSettings
        ? keepUnchangedSettings(state.settings, nextSettings, normalizedUpdates)
        : state.settings
      if (!persisted || target.kind !== 'environment') {
        return persisted
      }
      const defaults =
        state.worktreeVisibilityDefaultsByHost[toRuntimeExecutionHostId(target.environmentId)] ??
        currentSettings?.worktreeVisibilityDefaults
      if (
        target.environmentId ===
          (state.worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId ??
            supportedRuntimeEnvironmentId) &&
        defaults
      ) {
        return { ...persisted, worktreeVisibilityDefaults: defaults }
      }
      const { worktreeVisibilityDefaults: _unsupported, ...settingsWithoutDefaults } = persisted
      return settingsWithoutDefaults as GlobalSettings
    })(),
    ...('worktreeVisibilityDefaults' in normalizedUpdates
      ? {
          worktreeVisibilityDefaultsByHost: {
            ...state.worktreeVisibilityDefaultsByHost,
            [LOCAL_EXECUTION_HOST_ID]: (nextSettings as GlobalSettings | undefined)
              ?.worktreeVisibilityDefaults ??
              normalizedUpdates.worktreeVisibilityDefaults ?? { external: 'hide' }
          }
        }
      : {})
  }))
}
