import { useCallback, useMemo, useSyncExternalStore } from 'react'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  A2UI_SURFACES_PREFERENCE,
  mobileNativeChatHostPreference
} from '../preferences/mobile-native-chat-host-preference'
import type { MobileNativeChatA2uiContextValue } from './mobile-native-chat-a2ui-context'

const hidden = (): boolean => false

/** The paired desktop's a2ui-surfaces setting as a context value: `!== true` — absent, false or no client — collapses to null. */
export function useMobileNativeChatA2ui(options: {
  pairedHostClient: RpcClient | null
  sessionId: string | null
  sendAction: (line: string) => void
}): MobileNativeChatA2uiContextValue | null {
  const { pairedHostClient, sessionId, sendAction } = options
  const preference = pairedHostClient
    ? mobileNativeChatHostPreference(pairedHostClient, A2UI_SURFACES_PREFERENCE)
    : null
  const subscribe = useCallback(
    (listener: () => void) => (preference ? preference.subscribe(listener) : () => {}),
    [preference]
  )
  const surfaces = useSyncExternalStore(subscribe, preference?.getSnapshot ?? hidden, hidden)
  return useMemo(
    () => (surfaces === true && sessionId !== null ? { sessionId, sendAction } : null),
    [surfaces, sessionId, sendAction]
  )
}
