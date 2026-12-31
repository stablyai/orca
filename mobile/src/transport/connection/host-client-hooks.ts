import { useEffect, useRef, useState } from 'react'
import type { RpcClient } from '../rpc/rpc-client-contract'
import type { ConnectionState } from './connection-state'
import type { HostProfile } from '../../host-catalog/host-profile'
import type { HostClientAcquisition } from './host-client-acquisition-registry'
import type { ForceReconnect } from './rpc-client-context-contract'
import { useRpcClientContext } from './client-context'

export function useHostClient(
  hostId: string | undefined,
  options?: { passive?: boolean }
): {
  client: RpcClient | null
  clientId: string | null
  state: ConnectionState
} {
  const ctx = useRpcClientContext()
  const passive = options?.passive === true
  const [, force] = useState(0)
  const [state, setState] = useState<ConnectionState>(() =>
    hostId ? (ctx.getKnownState(hostId) ?? 'connecting') : 'disconnected'
  )
  const clientRef = useRef<RpcClient | null>(null)
  const clientHostIdRef = useRef<string | undefined>(hostId)
  const acquisitionRef = useRef<HostClientAcquisition>({})

  useEffect(() => {
    if (!hostId) {
      clientRef.current = null
      clientHostIdRef.current = undefined
      setState('disconnected')
      return
    }
    clientHostIdRef.current = hostId
    let cancelled = false
    const unsub = ctx.subscribeHostState(hostId, (next) => {
      if (cancelled) {
        return
      }
      setState(next)
      const found = ctx.getAllClients().find((entry) => entry.hostId === hostId)
      if (found && found.client !== clientRef.current) {
        clientRef.current = found.client
        force((n) => n + 1)
      } else if (!found && clientRef.current) {
        clientRef.current = null
        force((n) => n + 1)
      }
    })
    const initial = ctx.acquire(hostId, acquisitionRef.current, undefined, passive)
    clientRef.current = initial
    setState(ctx.getKnownState(hostId) ?? 'connecting')
    if (initial) {
      force((n) => n + 1)
    }
    return () => {
      cancelled = true
      unsub()
      ctx.release(hostId, acquisitionRef.current)
      clientRef.current = null
      clientHostIdRef.current = undefined
    }
  }, [ctx, hostId, passive])

  const bound = clientHostIdRef.current === hostId
  const boundClient = bound ? clientRef.current : null
  const boundState = bound
    ? state
    : hostId
      ? (ctx.getKnownState(hostId) ?? 'connecting')
      : 'disconnected'
  return {
    client: boundClient,
    clientId: boundClient && hostId ? ctx.getClientId(hostId) : null,
    state: boundState
  }
}

export function useRefreshHostClient(): (hostId: string) => void {
  return useRpcClientContext().refreshHostClient
}

export function useForgetHostClient(): (hostId: string) => void {
  return useRpcClientContext().forgetHostClient
}

export function useDisconnectHostClient(): (hostId: string) => void {
  return useRpcClientContext().disconnectHostClient
}

export function useForceReconnect(): ForceReconnect {
  return useRpcClientContext().forceReconnect
}

/** Retry for a refused pairing, which can be a passing one (#5200); null where a redial can't clear it. */
export function useRetryRefusedPairing(hostId: string): (() => void) | null {
  const { forceReconnect, redialsRefused } = useRpcClientContext()
  return hostId && redialsRefused ? () => void forceReconnect(hostId) : null
}

export function usePrimeHosts(): (hosts: HostProfile[]) => void {
  return useRpcClientContext().primeHosts
}
