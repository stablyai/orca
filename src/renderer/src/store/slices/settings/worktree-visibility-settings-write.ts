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
import {
  captureHttpsOnlyObservation,
  claimHttpsOnlyGeneration,
  httpsOnlyGenerationIsProcessed,
  httpsOnlyObservationSuperseded,
  nextHttpsOnlyWriteGeneration,
  preserveNewerHttpsOnlyObservation,
  reconcileInvalidatedHttpsOnly
} from './https-only-write-generation'
import { mergeAppRailSettings } from '../ui/app-rail-preview-preferences'

export {
  captureHttpsOnlyObservation,
  httpsOnlyPolicyDiffers,
  invalidateHttpsOnlyWrites,
  invalidateHttpsOnlyWritesForObservation
} from './https-only-write-generation'

// A switch publishes a snapshot taken before hydration; keep a policy observed since that snapshot.
export function switchedSettingsWithNewerHttpsOnly(
  hydrated: GlobalSettings,
  current: GlobalSettings | null,
  railChanged: boolean,
  observation: number
): GlobalSettings {
  const published = current && railChanged ? mergeAppRailSettings(hydrated, current) : hydrated
  return preserveNewerHttpsOnlyObservation(published, current, observation)
}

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
  const httpsOnlyGeneration =
    'runtimePairingHttpsOnly' in normalizedUpdates ? nextHttpsOnlyWriteGeneration() : null
  const httpsOnlyObservation = captureHttpsOnlyObservation()
  const claimHttpsOnlyProcessing = (): boolean => claimHttpsOnlyGeneration(httpsOnlyGeneration)
  const reconcileInvalidated = (): Promise<void> =>
    reconcileInvalidatedHttpsOnly({
      generation: httpsOnlyGeneration,
      observation: httpsOnlyObservation,
      set
    })
  // Why: main already committed this policy, so a fenced-out reply must still reconcile it here.
  const reconcileHttpsOnly = async (
    committed: GlobalSettings | null | undefined
  ): Promise<void> => {
    if (!committed) {
      return
    }
    if (!claimHttpsOnlyProcessing()) {
      await reconcileInvalidated()
      return
    }
    const value = committed.runtimePairingHttpsOnly
    set((state) =>
      state.settings ? { settings: { ...state.settings, runtimePairingHttpsOnly: value } } : state
    )
  }
  const retainNewerHttpsOnly = (state: AppState, settings: GlobalSettings): GlobalSettings => {
    if (!state.settings) {
      return settings
    }
    const superseded =
      httpsOnlyGeneration !== null
        ? httpsOnlyGenerationIsProcessed(httpsOnlyGeneration)
        : httpsOnlyObservationSuperseded(httpsOnlyObservation)
    return superseded
      ? { ...settings, runtimePairingHttpsOnly: state.settings.runtimePairingHttpsOnly }
      : settings
  }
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
        if (localSettings && !shouldPublish()) {
          await reconcileHttpsOnly(localSettings)
        } else if (localSettings && shouldPublish()) {
          const claimed = claimHttpsOnlyProcessing()
          set((state) => {
            const currentTarget = defaultScopeHost(state.settings)
            const stillFocused =
              currentTarget.kind === 'environment' &&
              currentTarget.environmentId === target.environmentId
            const defaults =
              state.worktreeVisibilityDefaultsByHost[
                toRuntimeExecutionHostId(target.environmentId)
              ] ?? currentSettings?.worktreeVisibilityDefaults
            const local = claimed ? localSettings : retainNewerHttpsOnly(state, localSettings)
            return {
              settings:
                stillFocused && defaults
                  ? { ...local, worktreeVisibilityDefaults: defaults }
                  : state.settings && claimed
                    ? { ...state.settings, runtimePairingHttpsOnly: local.runtimePairingHttpsOnly }
                    : state.settings
            }
          })
          if (!claimed) {
            await reconcileInvalidated()
          }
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
      await reconcileHttpsOnly(nextSettings)
      return
    }
    const claimed = claimHttpsOnlyProcessing()
    set((state) => {
      const currentTarget = defaultScopeHost(state.settings)
      const stillFocused =
        currentTarget.kind === 'environment' && currentTarget.environmentId === target.environmentId
      return {
        settings:
          stillFocused && nextSettings
            ? claimed
              ? nextSettings
              : retainNewerHttpsOnly(state, nextSettings)
            : state.settings && claimed && nextSettings
              ? { ...state.settings, runtimePairingHttpsOnly: nextSettings.runtimePairingHttpsOnly }
              : state.settings,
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
    if (!claimed) {
      await reconcileInvalidated()
    }
    return
  }
  const nextSettings = await writeLocalSettings(normalizedUpdates)
  onAcknowledged?.(nextSettings)
  if (!shouldPublish()) {
    await reconcileHttpsOnly(nextSettings)
    return
  }
  const claimed = claimHttpsOnlyProcessing()
  set((state) => ({
    settings: (() => {
      const persisted = nextSettings
        ? keepUnchangedSettings(
            state.settings,
            claimed ? nextSettings : retainNewerHttpsOnly(state, nextSettings),
            normalizedUpdates
          )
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
  if (!claimed) {
    await reconcileInvalidated()
  }
}
