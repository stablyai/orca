import { useCallback, useMemo, useState } from 'react'
import { recomputeOn } from '../hooks/recompute-on'
import { useAppScreenFocus } from '../navigation/use-app-screen-focus'
import { useRpcClientContext } from '../transport/connection/client-context'
import { isEarlyConnectRetry } from '../transport/connection/connection-health'
import { useAllHostClients } from '../transport/connection/use-all-host-clients'

export function useFocusedSettingsHostClients(hostIds: string[]) {
  const [focused, setFocused] = useState(false)
  const connections = useRpcClientContext()

  useAppScreenFocus(
    useCallback(() => {
      setFocused(true)
      return () => setFocused(false)
    }, [])
  )

  const clients = useAllHostClients(focused ? hostIds : [], {
    closeUnusedOnRelease: true
  })
  // Computers that don't answer, as opposed to ones still being reached.
  const offline = useMemo(
    () =>
      recomputeOn([clients], () => {
        const { getKnownState, getReconnectAttempt } = connections
        return new Set(
          hostIds.filter((id) => {
            const state = getKnownState(id)
            return (
              state === 'disconnected' ||
              state === 'auth-failed' ||
              (state !== null &&
                state !== 'connected' &&
                !isEarlyConnectRetry('reconnecting', () => getReconnectAttempt(id)))
            )
          })
        )
      }),
    [clients, connections, hostIds]
  )
  return { clients, offline, focused }
}
