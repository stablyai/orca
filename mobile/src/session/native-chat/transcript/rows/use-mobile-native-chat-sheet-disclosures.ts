import { useMemo } from 'react'
import { useMobileNativeChatScopedOpenKeys } from '../turn-state/use-mobile-native-chat-scoped-open-keys'
import type { MobileNativeChatSheetDisclosures } from '../projection/use-mobile-native-chat-row-props'

/** The sheet's own reasoning and user-message disclosures, reset when its shown child changes. */
export function useMobileNativeChatSheetDisclosures(
  scopeKey: string
): MobileNativeChatSheetDisclosures {
  const [openReasoning, onToggleReasoning] = useMobileNativeChatScopedOpenKeys(scopeKey)
  const [openUserMessages, onToggleUserMessage] = useMobileNativeChatScopedOpenKeys(scopeKey)
  return useMemo(
    () => ({ openReasoning, onToggleReasoning, openUserMessages, onToggleUserMessage }),
    [openReasoning, onToggleReasoning, openUserMessages, onToggleUserMessage]
  )
}
