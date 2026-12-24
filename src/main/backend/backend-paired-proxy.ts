import type { BackendRuntimeCoreIpcHostParams } from '../../shared/backend/backend-runtime-contract'
import { setPairedRuntimeProxyResolver } from '../../shared/remote-runtime/requests/paired-runtime-websocket'
import { lookupPairedRuntimeRoute } from '../network/websocket-proxy-route'

export function installBackendPairedProxy(
  callHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<unknown>
): () => void {
  const resolveSystem = async (origin: string): Promise<string> => {
    const decision = await callHost({ op: 'pairedSystemProxy', origin })
    if (typeof decision !== 'string') {
      throw new Error('Desktop system proxy lookup unavailable')
    }
    return decision
  }
  setPairedRuntimeProxyResolver((target, environmentId) =>
    lookupPairedRuntimeRoute(target, resolveSystem, environmentId)
  )
  return () => setPairedRuntimeProxyResolver(null)
}
