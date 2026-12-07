import { useEffect, useRef } from 'react'
import type { MobileSessionTabSwitchingModel } from '../../../session/tabs/use-mobile-session-tab-switching'
import * as streamSub from './mobile-terminal-stream-subscribe'

export function useReconcileVisibleTerminalSubscriptions(s: MobileSessionTabSwitchingModel): void {
  const { connState, terminalResume, unsubscribeTerminal, subscribeToTerminal } = s
  const visibleKey = s.visibleTerminalHandles.join('\0')
  const connSeenRef = useRef(connState)
  const routeSeenRef = useRef(s.routeShownRef.current)
  useEffect(() => {
    streamSub.applyPendingRouteOpen(s, subscribeToTerminal)
  }, [s.openIntentRequest, subscribeToTerminal])
  useEffect(() => {
    const visible = s.visibleTerminalHandlesRef.current
    const lost = connSeenRef.current === 'connected' && connState !== 'connected'
    connSeenRef.current = connState
    const returned = !routeSeenRef.current && s.routeShownRef.current
    routeSeenRef.current = s.routeShownRef.current
    const unsubs = s.terminalUnsubsRef.current
    const explicit = s.explicitOpenHandlesRef.current
    for (const h of unsubs.keys()) {
      if (!visible.includes(h) || (lost && terminalResume.canResume(h))) {
        unsubscribeTerminal(h)
      }
    }
    for (const h of explicit) {
      if (!streamSub.preservesExplicitOpenOnRelease(s, h)) {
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
