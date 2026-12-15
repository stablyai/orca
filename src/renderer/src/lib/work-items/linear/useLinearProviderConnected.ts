import { getProviderRuntimeContextKey } from '@/runtime/hosts/observations/provider-runtime-context'
import { useAppStoreFields } from '@/store/use-app-store-keys'

// Share visibility policy between Settings nav/page and reject another runtime’s cached status.
export function useLinearProviderConnected(): boolean {
  // Cmd+J retains this hook globally; select only visibility so unrelated metadata cannot rerender the palette.
  return useAppStoreFields(
    ['linearStatusContextKey', 'settings', 'linearStatus'],
    (state) =>
      state.linearStatusContextKey === getProviderRuntimeContextKey(state.settings) &&
      state.linearStatus.connected
  )
}
