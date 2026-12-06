import { useCallback, useSyncExternalStore } from 'react'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  CI_RESULT_LINES_PREFERENCE,
  mobileNativeChatHostPreference,
  PROMPT_SUGGESTIONS_PREFERENCE,
  type MobileNativeChatHostPreferenceKind
} from './mobile-native-chat-host-preference'

const hidden = (): boolean => false

// The paired desktop owns these display settings, so only it answers.
function useMobileNativeChatDesktopPreference(
  pairedHostClient: RpcClient | null,
  kind: MobileNativeChatHostPreferenceKind,
  active: boolean
): boolean {
  const preference = pairedHostClient
    ? mobileNativeChatHostPreference(pairedHostClient, kind)
    : null
  const subscribe = useCallback(
    (listener: () => void) => (preference && active ? preference.subscribe(listener) : () => {}),
    [preference, active]
  )
  return useSyncExternalStore(subscribe, preference?.getSnapshot ?? hidden, hidden)
}

/** The paired desktop's last reported CI result lines setting. */
export function useMobileNativeChatCiResultLines(
  pairedHostClient: RpcClient | null,
  active: boolean
): boolean {
  return useMobileNativeChatDesktopPreference(pairedHostClient, CI_RESULT_LINES_PREFERENCE, active)
}

/** The paired desktop's Suggested prompts setting (Settings > Chat). */
export function useMobileNativeChatPromptSuggestions(
  pairedHostClient: RpcClient | null,
  active: boolean
): boolean {
  return useMobileNativeChatDesktopPreference(
    pairedHostClient,
    PROMPT_SUGGESTIONS_PREFERENCE,
    active
  )
}
