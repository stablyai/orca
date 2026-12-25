import { useEnvironmentRuntimeContextKey } from '@/runtime/hosts/observations/provider-runtime-context'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { hasUsableLinearAccess } from '../../../../../shared/linear/linear-usable-access'

// Share visibility policy between Settings nav/page and reject another runtime’s cached status.
export function useLinearProviderConnected(): boolean {
  // Cmd+J retains this hook globally; select only visibility so unrelated metadata cannot rerender the palette.
  const environmentId = useAppStoreKey(
    'settings',
    (s) => s?.activeRuntimeEnvironmentId?.trim() || null
  )
  const contextKey = useEnvironmentRuntimeContextKey(environmentId)
  return useAppStoreFields(
    ['linearStatusContextKey', 'linearStatus'],
    (state) =>
      state.linearStatusContextKey === contextKey && hasUsableLinearAccess(state.linearStatus)
  )
}
