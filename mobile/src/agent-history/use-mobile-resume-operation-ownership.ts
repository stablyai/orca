import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../transport/connection/connection-state'
import { translate } from '../i18n/mobile-i18n'

export type MobileResumeOperationOwnership = {
  /** Throws once the connection moved: a request must not go out on a different one. */
  assertCurrentOwner: () => void
  /** The screen still shows this workspace, whatever the connection did since. */
  isStillShown: () => boolean
}

export function useMobileResumeOperationOwnership(
  hostId: string,
  worktreeId: string,
  client: RpcClient | null,
  connection: ConnectionState
): () => MobileResumeOperationOwnership {
  const generation = client?.getGeneration?.()
  const owner = useMemo(
    () => ({ hostId, worktreeId, client, connection, generation }),
    [hostId, worktreeId, client, connection, generation]
  )
  const currentOwner = useRef<typeof owner | null>(owner)
  useLayoutEffect(() => {
    currentOwner.current = owner
    return () => {
      currentOwner.current = null
    }
  }, [owner])
  return useCallback(
    () => ({
      assertCurrentOwner: () => {
        if (
          currentOwner.current !== owner ||
          owner.connection !== 'connected' ||
          !owner.client ||
          owner.client.getState() !== 'connected' ||
          owner.client.getGeneration?.() !== owner.generation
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
        currentOwner.current.worktreeId === owner.worktreeId
    }),
    [owner]
  )
}
