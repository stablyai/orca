import type { MobileSessionGroups } from '../../../session/mobile-session-groups'
import { useEffect, useRef } from 'react'

type MobileTerminalCreateRouteOwnerScope = Pick<
  MobileSessionGroups,
  'route' | 'connection' | 'tabState' | 'creation'
>

export function useMobileTerminalCreateRouteOwner(scope: MobileTerminalCreateRouteOwnerScope) {
  const { hostId, worktreeId } = scope.route
  const { client } = scope.connection
  const { sessionTabsRef } = scope.tabState
  const { creatingTerminalRef, setCreating, setPendingTab } = scope.creation
  const activationRef = useRef<symbol | null>(null)
  useEffect(() => {
    const activation = Symbol('session-create-route')
    activationRef.current = activation
    return () => {
      if (activationRef.current === activation) {
        activationRef.current = null
        creatingTerminalRef.current = null
        setCreating(false)
        setPendingTab(null)
      }
    }
  }, [hostId, worktreeId, client, creatingTerminalRef, setCreating, setPendingTab])

  return (sourceSessionId?: string) => {
    const activation = activationRef.current
    const isRouteCurrent = () => activation !== null && activationRef.current === activation
    const isCurrent = () =>
      isRouteCurrent() &&
      (!sourceSessionId ||
        sessionTabsRef.current.some(
          (tab) => tab.type === 'agent-session' && tab.sessionId === sourceSessionId
        ))
    return { isRouteCurrent, isCurrent }
  }
}
