import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { getHostSettingOverride } from '#shared/execution-host/host-setting-overrides'
import { runtimeEnvironmentById } from '@/runtime/hosts/runtime-environment-catalog-index'
import type { AppState } from '@/store/types'
import { useAppStoreFields } from '@/store/use-app-store-keys'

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
