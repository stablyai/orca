import { useEffect, useRef } from 'react'
import { pendingSelectionWantsHandle } from '../../../session/tabs/pending-session-selection'
import type { MobileSessionTabSwitchingModel } from '../../../session/tabs/use-mobile-session-tab-switching'

export function useReconcileVisibleTerminalSubscriptions(
  scope: MobileSessionTabSwitchingModel
): void {
  const { connState, terminalResume, unsubscribeTerminal, subscribeToTerminal } = scope
  const visibleKey = scope.visibleTerminalHandles.join('\0')
  const connSeenRef = useRef(connState)
  const routeSeenRef = useRef(scope.routeShownRef.current)
  useEffect(() => {
    const visible = scope.visibleTerminalHandlesRef.current
    const lost = connSeenRef.current === 'connected' && connState !== 'connected'
    connSeenRef.current = connState
    const returned = !routeSeenRef.current && scope.routeShownRef.current
    routeSeenRef.current = scope.routeShownRef.current
    const unsubs = scope.terminalUnsubsRef.current
    const explicit = scope.explicitOpenHandlesRef.current
    for (const h of unsubs.keys()) {
      if (!visible.includes(h) || (lost && terminalResume.canResume(h))) {
        unsubscribeTerminal(h)
      }
    }
    for (const h of explicit) {
      if (
        !visible.includes(h) &&
        !pendingSelectionWantsHandle(scope.pendingSelectionRef.current, h)
      ) {
        explicit.delete(h)
      }
    }
    if (returned) {
      visible.forEach((h) => !unsubs.has(h) && explicit.add(h))
    }
    if (connState === 'connected') {
      visible.forEach((h) => subscribeToTerminal(h))
    }
  }, [visibleKey, connState, subscribeToTerminal, terminalResume, unsubscribeTerminal])
}
