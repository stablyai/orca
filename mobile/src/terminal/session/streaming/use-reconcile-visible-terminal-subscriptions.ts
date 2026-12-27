import type { MobileSessionGroups } from '../../../session/mobile-session-groups'
import { useEffect, useRef } from 'react'
import * as sub from './mobile-terminal-stream-subscribe'
import type { RouteOpenScope, HeldOpenScope } from './mobile-terminal-stream-scopes'
export type ReconcileVisibleTerminalSubscriptionsScope = Pick<
  MobileSessionGroups,
  'connection' | 'panes' | 'visiblePanes' | 'streams' | 'subscriptions' | 'terminalSubscriber'
> &
  RouteOpenScope &
  HeldOpenScope

export function useReconcileVisibleTerminalSubscriptions(
  s: ReconcileVisibleTerminalSubscriptionsScope
): void {
  const { connState } = s.connection
  const { terminalResume, unsubscribeTerminal } = s.subscriptions
  const { subscribeToTerminal } = s.terminalSubscriber
  const visibleKey = s.visiblePanes.visibleTerminalHandles.join('\0')
  // Why: React Compiler memoizes an array of hook calls, so later renders skip the hooks and the screen crashes.
  const connSeenRef = useRef(connState)
  const routeSeenRef = useRef(s.panes.routeShownRef.current)
  useEffect(
    () => sub.applyPendingRouteOpen(s, subscribeToTerminal),
    [s.subscriptions.openIntentRequest, subscribeToTerminal]
  )
  useEffect(() => {
    const visible = s.panes.visibleTerminalHandlesRef.current
    const lost = connSeenRef.current === 'connected' && connState !== 'connected'
    const returned = !routeSeenRef.current && s.panes.routeShownRef.current
    connSeenRef.current = connState
    routeSeenRef.current = s.panes.routeShownRef.current
    const [unsubs, explicit] = [
      s.streams.terminalUnsubsRef.current,
      s.streams.explicitOpenHandlesRef.current
    ]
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
