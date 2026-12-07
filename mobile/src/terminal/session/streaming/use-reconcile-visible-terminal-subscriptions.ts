import { useEffect, useRef } from 'react'
import { pendingSelectionWantsHandle } from '../../../session/tabs/pending-session-selection'
import type { MobileSessionTabSwitchingModel } from '../../../session/tabs/use-mobile-session-tab-switching'

export function useReconcileVisibleTerminalSubscriptions(
  scope: MobileSessionTabSwitchingModel
): void {
  const {
    visibleTerminalHandles,
    visibleTerminalHandlesRef,
    connState,
    routeShownRef,
    terminalUnsubsRef,
    explicitOpenHandlesRef,
    pendingSelectionRef,
    terminalResume,
    unsubscribeTerminal,
    subscribeToTerminal
  } = scope
  const visibleKey = visibleTerminalHandles.join('\0')
  const connStateSeenRef = useRef(connState)
  const routeShownSeenRef = useRef(routeShownRef.current)
  useEffect(() => {
    const visible = visibleTerminalHandlesRef.current
    const lostConnection = connStateSeenRef.current === 'connected' && connState !== 'connected'
    connStateSeenRef.current = connState
    const returnedToRoute = !routeShownSeenRef.current && routeShownRef.current
    routeShownSeenRef.current = routeShownRef.current
    // Cancel resumable streams on a lost connection, or the shell replays them as snapshots; connected resubscribes each from where its xterm stopped.
    for (const handle of terminalUnsubsRef.current.keys()) {
      if (!visible.includes(handle) || (lostConnection && terminalResume.canResume(handle))) {
        unsubscribeTerminal(handle)
      }
    }
    for (const handle of explicitOpenHandlesRef.current) {
      if (
        !visible.includes(handle) &&
        !pendingSelectionWantsHandle(pendingSelectionRef.current, handle)
      ) {
        explicitOpenHandlesRef.current.delete(handle)
      }
    }
    if (returnedToRoute) {
      for (const handle of visible) {
        if (!terminalUnsubsRef.current.has(handle)) {
          explicitOpenHandlesRef.current.add(handle)
        }
      }
    }
    if (connState === 'connected') {
      for (const handle of visible) {
        subscribeToTerminal(handle)
      }
    }
  }, [
    visibleKey,
    connState,
    explicitOpenHandlesRef,
    pendingSelectionRef,
    routeShownRef,
    subscribeToTerminal,
    terminalResume,
    terminalUnsubsRef,
    unsubscribeTerminal,
    visibleTerminalHandlesRef
  ])
}
