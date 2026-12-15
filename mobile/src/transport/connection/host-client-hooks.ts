import { useEffect, useRef, useState } from 'react'
import type { RpcClient } from '../rpc/rpc-client-contract'
import type { ConnectionState } from './connection-state'
import type { HostProfile } from '../../host-catalog/host-profile'
import type { HostClientAcquisition } from './host-client-acquisition-registry'
import type { ForceReconnect } from './rpc-client-context-contract'
import { useRpcClientContext } from './client-context'

export function useHostClient(hostId: string | undefined): {
  client: RpcClient | null
  clientId: string | null
  state: ConnectionState
} {
  const ctx = useRpcClientContext()
  const [, force] = useState(0)
  const [state, setState] = useState<ConnectionState>(() =>
    hostId ? (ctx.getKnownState(hostId) ?? 'connecting') : 'disconnected'
  )
  const clientRef = useRef<RpcClient | null>(null)
  const clientIdRef = useRef<string | null>(null)
  const clientHostIdRef = useRef<string | undefined>(hostId)
  const acquisitionRef = useRef<HostClientAcquisition>({})

  useEffect(() => {
    if (!hostId) {
      clientRef.current = null
      clientIdRef.current = null
      clientHostIdRef.current = undefined
      setState('disconnected')
      return
    }
    clientHostIdRef.current = hostId
    let cancelled = false
    const syncClient = (explicitClient?: RpcClient | null) => {
      const nextClient =
        explicitClient ??
        ctx.getAllClients().find((entry) => entry.hostId === hostId)?.client ??
        null
      const nextClientId = nextClient ? ctx.getClientId(hostId) : null
      if (nextClient !== clientRef.current || nextClientId !== clientIdRef.current) {
        clientRef.current = nextClient
        clientIdRef.current = nextClientId
        force((n) => n + 1)
      }
    }
    const unsub = ctx.subscribeHostState(hostId, (next) => {
      if (cancelled) {
        return
      }
      setState(next)
      syncClient()
    })
    const initial = ctx.acquire(hostId, acquisitionRef.current)
    syncClient(initial)
    setState(ctx.getKnownState(hostId) ?? 'connecting')
    return () => {
      cancelled = true
      unsub()
      ctx.release(hostId, acquisitionRef.current)
      clientRef.current = null
      clientIdRef.current = null
      clientHostIdRef.current = undefined
    }
  }, [ctx, hostId])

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

export function usePrimeHosts(): (hosts: HostProfile[]) => void {
  return useRpcClientContext().primeHosts
}
