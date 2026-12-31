import { placeCreatedSessionTab } from '#shared/workspace-layout/tab-groups/session-tab-placement'
import type { CreatedTerminalTab } from '../../../session/tabs/pending-session-selection'
import { armCreatedSelection } from '../../../session/tabs/unlisted-created-tab'
import {
  terminalRecordsEqual,
  type TerminalRecord as Terminal
} from '../inventory/mobile-terminal-records'
import { clearPendingTerminalSelection } from '../streaming/mobile-terminal-stream-subscribe'
import { terminalCreateCopy } from './mobile-session-terminal-create-copy'
import type { MobileSessionTerminalCreateScope } from './mobile-session-terminal-create-scope'

/** Brings a terminal the computer just made to the front, ahead of the list that will name it. */
export function openCreatedTerminal(
  scope: MobileSessionTerminalCreateScope,
  created: CreatedTerminalTab,
  options: { afterTabId: string | undefined; placeInStrip: boolean; isCurrent: () => boolean }
): void {
  const { afterTabId, placeInStrip, isCurrent } = options
  const { setTerminals, terminalsRef } = scope.terminalState
  const { setSessionTabs, setActiveHandle, setActiveSessionTabId } = scope.tabState
  const { activeHandleRef, activeSessionTabTypeRef, pendingSelectionRef } = scope.selection
  // Unsubscribe the old terminal to arm restoration of its desktop dimensions.
  const prev = activeHandleRef.current
  if (prev) {
    scope.subscriptions.unsubscribeTerminal(prev)
  }
  // Protect the new tab until host snapshots catch up or the pane can blank.
  armCreatedSelection(
    { pendingSelectionRef, sessionTabsRef: scope.tabState.sessionTabsRef },
    created,
    afterTabId
  )
  activeSessionTabTypeRef.current = 'terminal'
  setActiveSessionTabId(created.id)
  if (placeInStrip) {
    setSessionTabs((prev) =>
      !isCurrent() || prev.some((tab) => tab.id === created.id)
        ? prev
        : placeCreatedSessionTab(prev, { ...created, isActive: true }, afterTabId, {
            afterParentGroup: true
          })
    )
  }
  if (typeof created.terminal !== 'string') {
    // Clear old pending handles when create returns none so WebView-ready cannot subscribe stale state.
    clearPendingTerminalSelection(scope, created.id)
    activeHandleRef.current = null
    setActiveHandle(null)
    return
  }
  const createdHandle = created.terminal
  activeHandleRef.current = createdHandle
  setActiveHandle(createdHandle)
  setTerminals((prev) => {
    if (!isCurrent()) {
      return prev
    }
    const existing = prev.find((terminal) => terminal.handle === createdHandle)
    const createdTerminal: Terminal = {
      handle: createdHandle,
      title: created.title || existing?.title || terminalCreateCopy.terminalTitle(),
      terminalTheme: created.terminalTheme ?? existing?.terminalTheme,
      isActive: true
    }
    const next = existing
      ? prev.map((terminal) =>
          terminal.handle === createdHandle ? { ...terminal, ...createdTerminal } : terminal
        )
      : [...prev, createdTerminal]
    terminalsRef.current = next
    return existing && terminalRecordsEqual(prev, next) ? prev : next
  })
  scope.terminalSubscriber.subscribeToTerminal(createdHandle, { intent: 'user' })
}
