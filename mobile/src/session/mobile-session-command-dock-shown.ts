import type { MobileSessionGroups } from './mobile-session-groups'

export type SessionCommandDockVisibilityState = Pick<
  MobileSessionGroups,
  'tabState' | 'selection' | 'nativeChat'
>

// Only an active terminal surface gets the dock and its keys; loading, empty, offline, pending and non-terminal views do not.
export function sessionCommandDockShown(state: SessionCommandDockVisibilityState): boolean {
  if (!state.tabState.activeHandle || state.nativeChat.showNativeChat) {
    return false
  }
  if (state.selection.activeSessionTab === null) {
    return true
  }
  return (
    state.selection.activeSessionTab.type === 'terminal' &&
    typeof state.selection.activeSessionTab.terminal === 'string' &&
    state.selection.activeSessionTab.terminal.length > 0
  )
}
