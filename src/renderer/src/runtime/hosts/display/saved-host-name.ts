import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import { getHostSettingOverride } from '#shared/execution-host/host-setting-overrides'
import { runtimeEnvironmentById } from '@/runtime/hosts/runtime-environment-catalog-index'
import type { AppState } from '@/store/types'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'

/** A saved server's name as this user sees it: their rename, else the name it was saved with. */
export function savedHostName(
  state: Pick<AppState, 'settings' | 'runtimeEnvironments'>,
  environmentId: string | null
): string | undefined {
  return environmentId === null
    ? undefined
    : (getHostSettingOverride(
        state.settings,
        toRuntimeExecutionHostId(environmentId),
        'displayLabel'
      ) ?? runtimeEnvironmentById(state.runtimeEnvironments, environmentId)?.name)
}

export function useSavedHostName(environmentId: string | null): string | undefined {
  return useAppStoreFields(['settings', 'runtimeEnvironments'], (state) =>
    savedHostName(state, environmentId)
  )
}

/** `savedHostName`, only while the server is in this user's list: a rename outlives the server. */
export function useListedHostName(environmentId: string): string | undefined {
  return useAppStoreFields(['settings', 'runtimeEnvironments'], (state) =>
    runtimeEnvironmentById(state.runtimeEnvironments, environmentId)
      ? savedHostName(state, environmentId)
      : undefined
  )
}

/** This user's rename of this computer, if any. */
export function useLocalHostRename(): string | undefined {
  return useAppStoreKey('settings', (settings) =>
    getHostSettingOverride(settings, LOCAL_EXECUTION_HOST_ID, 'displayLabel')
  )
}
