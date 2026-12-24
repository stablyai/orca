import { useEffect, useRef } from 'react'
import type { MobileSessionTabSwitchingModel } from '../../../session/tabs/use-mobile-session-tab-switching'
import * as sub from './mobile-terminal-stream-subscribe'
import type { RouteOpenScope, HeldOpenScope } from './mobile-terminal-stream-scopes'
export type ReconcileVisibleTerminalSubscriptionsScope = Pick<
  MobileSessionTabSwitchingModel,
  | 'connState'
  | 'terminalResume'
  | 'unsubscribeTerminal'
  | 'subscribeToTerminal'
  | 'visibleTerminalHandles'
  | 'routeShownRef'
  | 'openIntentRequest'
  | 'visibleTerminalHandlesRef'
  | 'terminalUnsubsRef'
  | 'explicitOpenHandlesRef'
> &
  RouteOpenScope &
  HeldOpenScope

export function useReconcileVisibleTerminalSubscriptions(
  s: ReconcileVisibleTerminalSubscriptionsScope
): void {
  const { connState, terminalResume, unsubscribeTerminal, subscribeToTerminal } = s
  const visibleKey = s.visibleTerminalHandles.join('\0')
  // Why: React Compiler memoizes an array of hook calls, so later renders skip the hooks and the screen crashes.
  const connSeenRef = useRef(connState)
  const routeSeenRef = useRef(s.routeShownRef.current)
  useEffect(
    () => sub.applyPendingRouteOpen(s, subscribeToTerminal),
    [s.openIntentRequest, subscribeToTerminal]
  )
  useEffect(() => {
    const visible = s.visibleTerminalHandlesRef.current
    const lost = connSeenRef.current === 'connected' && connState !== 'connected'
    const returned = !routeSeenRef.current && s.routeShownRef.current
    connSeenRef.current = connState
    routeSeenRef.current = s.routeShownRef.current
    const [unsubs, explicit] = [s.terminalUnsubsRef.current, s.explicitOpenHandlesRef.current]
    for (const h of unsubs.keys()) {
      if (!visible.includes(h) || (lost && terminalResume.canResume(h))) {
        unsubscribeTerminal(h, { preserveExplicitOpen: visible.includes(h) })
      }
    }
    explicit.forEach((h) => !sub.preservesExplicitOpenOnRelease(s, h) && explicit.delete(h))
    if (returned) {
      visible.forEach((h) => !unsubs.has(h) && explicit.add(h))
    }
    if (connState === 'connected') {
      visible.forEach((h) => subscribeToTerminal(h))
    }
  }, [visibleKey, connState, subscribeToTerminal, terminalResume, unsubscribeTerminal])
}
