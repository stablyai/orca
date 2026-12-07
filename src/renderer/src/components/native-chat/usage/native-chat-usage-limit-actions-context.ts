import { createContext, useContext, type ReactNode } from 'react'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AutomaticAccountSwitchProvider } from '../../../../../shared/settings/host-owned-settings'

export type UsageLimitActions = {
  account: ReactNode
  autoSwitch?: {
    provider: AutomaticAccountSwitchProvider
    target: RuntimeClientTarget
  }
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
