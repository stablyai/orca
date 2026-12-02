import { createContext, useContext, type ReactNode } from 'react'
import type { NextAccountInOrder } from '../../../../../shared/agent-accounts/next-account-in-order'

export type UsageLimitActions = {
  account: ReactNode
  accountRecovery?: NextAccountInOrder & { validUntil?: number }
  handOff?: () => void
  disabled: boolean
  /** Hand off is gathering the chat's context. */
  preparing: boolean
}

/** Exported for fixtures and tests; `NativeChatUsageLimitActionsProvider` is the only production writer. */
export const UsageLimitActionsContext = createContext<UsageLimitActions | null>(null)

/** The account switcher and Hand off a usage-limit row offers; null outside a structured chat. */
export function useNativeChatUsageLimitActions(): UsageLimitActions | null {
  return useContext(UsageLimitActionsContext)
}
