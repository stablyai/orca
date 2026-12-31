import { useCallback, useContext, useLayoutEffect, useMemo, useRef } from 'react'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../transport/connection/connection-state'
import { translate } from '../i18n/mobile-i18n'
import { RouteBackActiveContext } from '../navigation/route-shown'

export type MobileResumeOperationOwnership = {
  /** Throws once the connection moved: a request must not go out on a different one. */
  assertCurrentOwner: () => void
  /** The screen still shows this workspace, whatever the connection did since. */
  isStillShown: () => boolean
  /** False while another screen of the page covers this one, so navigating would act on that screen. */
  isTopRoute: () => boolean
}

export function useMobileResumeOperationOwnership(
  hostId: string,
  worktreeId: string,
  client: RpcClient | null,
  connection: ConnectionState
): () => MobileResumeOperationOwnership {
  const owner = useMemo(
    () => ({ hostId, worktreeId, client, connection }),
    [hostId, worktreeId, client, connection]
  )
  const currentOwner = useRef<typeof owner | null>(owner)
  useLayoutEffect(() => {
    currentOwner.current = owner
    return () => {
      currentOwner.current = null
    }
  }, [owner])
  const topRoute = useContext(RouteBackActiveContext)
  const latestTopRoute = useRef(topRoute)
  useLayoutEffect(() => {
    latestTopRoute.current = topRoute
  }, [topRoute])
  return useCallback(() => {
    // Read per claim: React Compiler keeps a render's read for as long as the client lives.
    const generation = owner.client?.getGeneration?.()
    return {
      assertCurrentOwner: () => {
        if (
          currentOwner.current !== owner ||
          owner.connection !== 'connected' ||
          !owner.client ||
          owner.client.getState() !== 'connected' ||
          owner.client.getGeneration?.() !== generation
        ) {
          throw new Error(
            translate(
              'agentHistory.resume.hostConnectionChanged',
              'Host connection changed. Retry resume.'
            )
          )
        }
      },
      isStillShown: () =>
        currentOwner.current?.hostId === owner.hostId &&
        currentOwner.current.worktreeId === owner.worktreeId,
      isTopRoute: () => latestTopRoute.current
    }
  }, [owner])
}
