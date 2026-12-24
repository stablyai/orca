import { useEffect, useRef } from 'react'
import type { MobileSessionAttachmentsModel } from '../../../files/attachments/use-mobile-session-attachments'

export type MobileTerminalCreateRouteOwnerScope = Pick<
  MobileSessionAttachmentsModel,
  'hostId' | 'worktreeId' | 'client' | 'sessionTabsRef' | 'creatingTerminalRef' | 'setCreating'
>

export function useMobileTerminalCreateRouteOwner(scope: MobileTerminalCreateRouteOwnerScope) {
  const { hostId, worktreeId, client, sessionTabsRef, creatingTerminalRef, setCreating } = scope
  const activationRef = useRef<symbol | null>(null)
  useEffect(() => {
    const activation = Symbol('session-create-route')
    activationRef.current = activation
    return () => {
      if (activationRef.current === activation) {
        activationRef.current = null
        creatingTerminalRef.current = null
        setCreating(false)
      }
    }
  }, [hostId, worktreeId, client, creatingTerminalRef, setCreating])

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
