import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  ensureTerminalDisplayModesLoaded,
  isTerminalDesktopWidthSaved
} from '../../../storage/terminal-display-mode-preferences'
import { terminalDisplayModeSet } from '../mobile-session-terminal-operations'

type TabEntry = { id: string; type: string; terminal?: string | null }

export function terminalTabIdForHandle(
  tabs: readonly TabEntry[] | undefined,
  handle: string,
  activeTab?: TabEntry | null
): string | null {
  const match = tabs?.find((tab) => tab.type === 'terminal' && tab.terminal === handle)
  if (match) {
    return match.id
  }
  return activeTab?.type === 'terminal' && activeTab.terminal === handle ? activeTab.id : null
}

/** Re-applies a saved per-terminal Desktop width choice when a host restarts or forgets it. */
export function restoreSavedTerminalDesktopWidth(args: {
  client: RpcClient
  handle: string
  hostId?: string
  worktreeId?: string
  tabId: string | null
  displayMode?: unknown
  deviceToken?: string | null
  isCurrent: () => boolean
  restoredRef: { current: boolean }
}): void {
  // Re-send an explicit pin once even if the host reports passive desktop mode.
  if (args.restoredRef.current || !args.hostId || !args.worktreeId || !args.tabId) {
    return
  }
  void ensureTerminalDisplayModesLoaded().then(() => {
    if (
      !args.isCurrent() ||
      args.restoredRef.current ||
      !isTerminalDesktopWidthSaved(args.hostId, args.worktreeId, args.tabId)
    ) {
      return
    }
    args.restoredRef.current = true
    void terminalDisplayModeSet
      .request(args.client, {
        terminal: args.handle,
        mode: 'desktop',
        ...(args.deviceToken ? { client: { id: args.deviceToken, type: 'mobile' as const } } : {})
      })
      .catch(() => {})
  })
}

export function wrapDisplayModeAdopter(
  adopt: (displayMode: unknown) => void,
  scope: {
    route: { hostId?: string; worktreeId?: string }
    tabState: { sessionTabsRef?: { current: readonly TabEntry[] } }
    selection: { activeSessionTab?: TabEntry | null }
    connectionRefs: { deviceTokenRef?: { current: string | null } }
  },
  client: RpcClient,
  handle: string,
  covered: boolean,
  isCurrent: () => boolean
): (displayMode: unknown) => void {
  const restoredRef = { current: false }
  return (displayMode) => {
    adopt(displayMode)
    if (!covered) {
      restoreSavedTerminalDesktopWidth({
        client,
        handle,
        hostId: scope.route.hostId,
        worktreeId: scope.route.worktreeId,
        tabId: terminalTabIdForHandle(
          scope.tabState.sessionTabsRef?.current,
          handle,
          scope.selection.activeSessionTab
        ),
        displayMode,
        deviceToken: scope.connectionRefs.deviceTokenRef?.current,
        isCurrent,
        restoredRef
      })
    }
  }
}
