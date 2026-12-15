import { useAppStoreKey } from '@/store/use-app-store-keys'

/** Tool calls and thinking start open when the reader keeps turn details expanded; their own toggle still wins. */
export function useNativeChatTurnDetailsOpen(): boolean {
  return useAppStoreKey('settings', (settings) => settings?.nativeChatExpandTurnDetails === true)
}
