import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { defaultScopeHost } from '@/runtime/hosts/selection/default-creation-host'
import { emitProviderAccountOrderChanged } from '@/lib/provider-accounts/provider-account-order-window-event'
import { structuralValuesEqualInOrder } from '../../../../../shared/collections/structural-value-equality'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { WorktreeVisibilityDefaults } from '../../../../../shared/repository/repo-types'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { AppState, AppStoreSet } from '../../types'
import type { SettingsPublicationFence } from './settings-owner-hydration-publication'

function writeRuntimeWorktreeVisibilityDefaults(
  target: Extract<RuntimeClientTarget, { kind: 'environment' }>,
  worktreeVisibilityDefaults: WorktreeVisibilityDefaults | undefined
) {
  return callRuntimeRpc(
    target,
    'settings.update',
    { worktreeVisibilityDefaults },
    { timeoutMs: 15_000 }
  )
}

export function saveWorktreeVisibilityDefaults(set: AppStoreSet, get: () => AppState) {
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
  shouldPublish?: SettingsPublicationFence
  onAcknowledged?: (settings: GlobalSettings) => void
  set: (updater: (state: AppState) => Partial<AppState>) => void
}): Promise<boolean> {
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
    const targetHostId = toRuntimeExecutionHostId(target.environmentId)
    const isStillFocused = (settings: GlobalSettings | null): boolean => {
      const current = defaultScopeHost(settings)
      return current.kind === 'environment' && current.environmentId === target.environmentId
    }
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
    const writtenLocalSettings =
      Object.keys(localUpdates).length > 0 ? await writeLocalSettings(localUpdates) : null
    const localSettings = writtenLocalSettings ?? currentSettings
    let nextSettings = localSettings
    if (target.environmentId === supportedRuntimeEnvironmentId) {
      let result: RpcResultByMethod['settings.update']
      try {
        result = await writeRuntimeWorktreeVisibilityDefaults(target, worktreeVisibilityDefaults)
      } catch (error) {
        if (writtenLocalSettings && shouldPublish({ invalidateOwnerHydration: false })) {
          set((state) => {
            const defaults =
              state.worktreeVisibilityDefaultsByHost[targetHostId] ??
              currentSettings?.worktreeVisibilityDefaults
            return {
              settings:
                isStillFocused(state.settings) && defaults
                  ? {
                      ...keepUnchangedSettings(state.settings, writtenLocalSettings, localUpdates),
                      worktreeVisibilityDefaults: defaults
                    }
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
    if (!shouldPublish({ ownerHostId: targetHostId })) {
      return false
    }
    set((state) => {
      const baseSettings = writtenLocalSettings
        ? keepUnchangedSettings(state.settings, writtenLocalSettings, localUpdates)
        : state.settings
      const publishedSettings = baseSettings
        ? {
            ...baseSettings,
            worktreeVisibilityDefaults: nextSettings?.worktreeVisibilityDefaults
          }
        : nextSettings
      return {
        settings: isStillFocused(state.settings) ? publishedSettings : state.settings,
        worktreeVisibilityDefaultsByHost:
          target.environmentId === supportedRuntimeEnvironmentId &&
          nextSettings?.worktreeVisibilityDefaults
            ? {
                ...state.worktreeVisibilityDefaultsByHost,
                [targetHostId]: nextSettings.worktreeVisibilityDefaults
              }
            : state.worktreeVisibilityDefaultsByHost
      }
    })
    return true
  }
  const nextSettings = await writeLocalSettings(normalizedUpdates)
  onAcknowledged?.(nextSettings)
  const ownerHostId =
    'worktreeVisibilityDefaults' in normalizedUpdates &&
    !('activeRuntimeEnvironmentId' in normalizedUpdates)
      ? LOCAL_EXECUTION_HOST_ID
      : undefined
  if (!shouldPublish(ownerHostId ? { ownerHostId } : undefined)) {
    return false
  }
  set((state) => ({
    settings: (() => {
      const persisted = nextSettings
        ? keepUnchangedSettings(state.settings, nextSettings, normalizedUpdates)
        : state.settings
      // Why: the default host may have changed while this save was in flight.
      const owner = defaultScopeHost(persisted)
      if (!persisted || owner.kind !== 'environment') {
        return persisted
      }
      const defaults =
        state.worktreeVisibilityDefaultsByHost[toRuntimeExecutionHostId(owner.environmentId)] ??
        currentSettings?.worktreeVisibilityDefaults
      if (
        owner.environmentId ===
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
  return true
}
