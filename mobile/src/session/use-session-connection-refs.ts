import { useRef } from 'react'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { MobileSessionGroups } from './mobile-session-groups'

/** The connection as of this render, for handlers and timers that outlive it. */
export function useSessionConnectionRefs({
  client,
  clientId,
  connState
}: MobileSessionGroups['connection']) {
  const deviceTokenRef = useRef<string | null>(clientId)
  const clientRef = useRef<RpcClient | null>(client)
  const connStateRef = useRef<ConnectionState>(connState)
  // Imperative input callbacks need these before commit, not from a later passive effect.
  // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
  deviceTokenRef.current = clientId
  // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
  clientRef.current = client
  // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
  connStateRef.current = connState
  return { deviceTokenRef, clientRef, connStateRef }
}
