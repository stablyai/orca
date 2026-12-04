import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { defaultScopeHost } from '@/runtime/hosts/selection/default-creation-host'
import { emitProviderAccountOrderChanged } from '@/lib/provider-account-order-window-event'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { WorktreeVisibilityDefaults } from '../../../../../shared/repository/repo-types'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { AppState } from '../../types'
import {
  applyArrivedLinkFields,
  withCurrentLinkFields
} from '@/lib/links/preferences/link-preference-publication'
import type { SettingsStateSetter } from './settings-owner-hydration-publication'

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
    if (Object.keys(localUpdates).length > 0) {
      applyArrivedLinkFields(set, localSettings, onAcknowledged)
    }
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
                  ? withCurrentLinkFields(
                      { ...localSettings, worktreeVisibilityDefaults: defaults },
                      state.settings
                    )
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
        settings: stillFocused
          ? withCurrentLinkFields(nextSettings, state.settings)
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
    return
  }
  const nextSettings = await writeLocalSettings(normalizedUpdates)
  // The acknowledgement names the write this reply answers, so only its own link fields read as an echo.
  applyArrivedLinkFields(set, nextSettings, onAcknowledged)
  onAcknowledged?.(nextSettings)
  if (!shouldPublish()) {
    return
  }
  set((state) => ({
    settings: (() => {
      const persisted = (nextSettings as GlobalSettings | undefined) ?? state.settings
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
