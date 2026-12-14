import { useAppStore } from '@/store'

/** Tool calls and thinking start open when the reader keeps turn details expanded; their own toggle still wins. */
export function useNativeChatTurnDetailsOpen(): boolean {
  return useAppStore((state) => state.settings?.nativeChatExpandTurnDetails === true)
}
