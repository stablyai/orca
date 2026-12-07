import { useEffect, useRef } from 'react'
import { pendingSelectionWantsHandle } from '../../../session/tabs/pending-session-selection'
import type { MobileSessionTabSwitchingModel } from '../../../session/tabs/use-mobile-session-tab-switching'

export function useReconcileVisibleTerminalSubscriptions(
  scope: MobileSessionTabSwitchingModel
): void {
  const {
    visibleTerminalHandles,
    connState,
    terminalResume,
    unsubscribeTerminal,
    subscribeToTerminal
  } = scope
  const visibleKey = visibleTerminalHandles.join('\0')
  const connStateSeenRef = useRef(connState)
  const routeShownSeenRef = useRef(scope.routeShownRef.current)
  useEffect(() => {
    const visible = scope.visibleTerminalHandlesRef.current
    const lostConnection = connStateSeenRef.current === 'connected' && connState !== 'connected'
    connStateSeenRef.current = connState
    if (lostConnection) {
      scope.awaitingInitialRouteOpenRef.current = false
    }
    const returnedToRoute = !routeShownSeenRef.current && scope.routeShownRef.current
    routeShownSeenRef.current = scope.routeShownRef.current
    // Cancel resumable streams on a lost connection, or the shell replays them as snapshots; connected resubscribes each from where its xterm stopped.
    for (const handle of scope.terminalUnsubsRef.current.keys()) {
      if (!visible.includes(handle) || (lostConnection && terminalResume.canResume(handle))) {
        unsubscribeTerminal(handle)
      }
    }
    for (const handle of scope.explicitOpenHandlesRef.current) {
      if (
        !visible.includes(handle) &&
        !pendingSelectionWantsHandle(scope.pendingSelectionRef.current, handle)
      ) {
        scope.explicitOpenHandlesRef.current.delete(handle)
      }
    }
    if (returnedToRoute) {
      visible.forEach((h) => {
        if (!scope.terminalUnsubsRef.current.has(h)) {
          scope.explicitOpenHandlesRef.current.add(h)
        }
      })
    }
    if (connState === 'connected') {
      visible.forEach((h) => subscribeToTerminal(h))
    }
  }, [visibleKey, connState, subscribeToTerminal, terminalResume, unsubscribeTerminal])
}
