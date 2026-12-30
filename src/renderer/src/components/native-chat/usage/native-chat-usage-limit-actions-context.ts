import { createContext, useContext, type ReactNode } from 'react'

export type UsageLimitActions = {
  account: ReactNode
  handOff?: () => void
  canAutoSwitch?: boolean
  showAutoSwitchLabel?: boolean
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
