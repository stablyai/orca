import type { MobileSessionBulkCloseModel } from './tabs/use-mobile-session-bulk-close'

export type SessionCommandDockVisibilityState = Pick<
  MobileSessionBulkCloseModel,
  'activeHandle' | 'activeSessionTab' | 'showNativeChat'
>

// Only an active terminal surface gets the dock and its keys; loading, empty, offline, pending and non-terminal views do not.
export function sessionCommandDockShown(state: SessionCommandDockVisibilityState): boolean {
  if (!state.activeHandle || state.showNativeChat) {
    return false
  }
  if (state.activeSessionTab === null) {
    return true
  }
  return (
    state.activeSessionTab.type === 'terminal' &&
    typeof state.activeSessionTab.terminal === 'string' &&
    state.activeSessionTab.terminal.length > 0
  )
}
