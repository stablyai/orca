import { useMemo } from 'react'
import type { MobileNativeChatCommandRefusalCauses } from '../composer/delivery/use-mobile-native-chat-send-error'

/** Why a typed chat command would be refused now: a turn runs or sends next, or a prompt is open. */
export function useMobileStructuredCommandRefusalCauses(
  working: boolean,
  prompt: boolean
): MobileNativeChatCommandRefusalCauses {
  return useMemo(() => ({ working, prompt }), [working, prompt])
}
