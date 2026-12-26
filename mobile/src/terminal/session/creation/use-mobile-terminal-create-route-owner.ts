import type { MobileSessionGroups } from '../../../session/mobile-session-groups'
import { useEffect, useRef } from 'react'
import { resolveMobileNativeChatSessionId } from '../../../session/native-chat/conversation/mobile-native-chat-eligibility'

export type MobileTerminalCreateRouteOwnerScope = Pick<
  MobileSessionGroups,
  'route' | 'connection' | 'tabState' | 'creation'
>

export function useMobileTerminalCreateRouteOwner(scope: MobileTerminalCreateRouteOwnerScope) {
  const { hostId, worktreeId } = scope.route
  const { client } = scope.connection
  const { sessionTabsRef } = scope.tabState
  const { creatingTerminalRef, setCreating } = scope.creation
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
      // A fork's source chat is still open: a chat session, or a terminal chat showing that session.
      (!sourceSessionId ||
        sessionTabsRef.current.some(
          (tab) => resolveMobileNativeChatSessionId(tab) === sourceSessionId
        ))
    return { isRouteCurrent, isCurrent }
  }
}
