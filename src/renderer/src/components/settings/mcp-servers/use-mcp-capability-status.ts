// Checks whether a host advertises `mcp-servers.v1`, surfacing offline/unreachable remote hosts
// with manual retry and automatic re-check on reconnect instead of staying on "checking" forever.
import { useCallback, useEffect, useState } from 'react'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { MCP_SERVERS_RUNTIME_CAPABILITY } from '../../../../../shared/mcp-servers/mcp-servers'
import { isConnectedRuntimeHostState } from '../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import {
  ensureLocalRuntimeCapabilities,
  readLocalRuntimeCapabilitiesOrUnknown
} from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'

export type McpCapabilityStatus = 'checking' | 'supported' | 'unsupported' | 'unreachable'

function readLocalMcpCapabilityStatus(): McpCapabilityStatus {
  const capabilities = readLocalRuntimeCapabilitiesOrUnknown()
  if (capabilities === null) {
    return 'checking'
  }
  return capabilities.includes(MCP_SERVERS_RUNTIME_CAPABILITY) ? 'supported' : 'unsupported'
}

export function useMcpCapabilityStatus(target: RuntimeClientTarget | null): {
  status: McpCapabilityStatus
  retry: () => void
} {
  const environmentId = target?.kind === 'environment' ? target.environmentId : null
  const key = target ? (environmentId === null ? 'local' : `environment:${environmentId}`) : null
  const [attempt, setAttempt] = useState(0)
  const [probe, setProbe] = useState<{
    key: string | null
    attempt: number
    status: McpCapabilityStatus
  }>(() => ({
    key,
    attempt: 0,
    status: target?.kind === 'local' ? readLocalMcpCapabilityStatus() : 'checking'
  }))

  const remoteConnected = useRuntimeHostStatusViewSelector(environmentId, (entry) =>
    environmentId ? isConnectedRuntimeHostState(runtimeHostConnectionStateForEntry(entry)) : true
  )
  const remoteVerification = useRuntimeHostStatusViewSelector(
    environmentId,
    (entry) => entry?.snapshot?.verification ?? null
  )

  useEffect(() => {
    if (environmentId === null) {
      return
    }
    return subscribeRuntimeHostContactRegained(environmentId, () => setAttempt((n) => n + 1))
  }, [environmentId])

  useEffect(() => {
    if (key === null) {
      return
    }
    let cancelled = false
    const run = async (): Promise<McpCapabilityStatus> => {
      if (environmentId === null) {
        const capabilities = await ensureLocalRuntimeCapabilities()
        if (capabilities === null) {
          return 'unreachable'
        }
        return capabilities.includes(MCP_SERVERS_RUNTIME_CAPABILITY) ? 'supported' : 'unsupported'
      }
      const supported = await runtimeEnvironmentSupportsCapability(
        environmentId,
        MCP_SERVERS_RUNTIME_CAPABILITY
      )
      return supported ? 'supported' : 'unsupported'
    }
    void run()
      .catch((): McpCapabilityStatus => 'unreachable')
      .then((status) => {
        if (!cancelled) {
          setProbe({ key, attempt, status })
        }
      })
    return () => {
      cancelled = true
    }
  }, [attempt, environmentId, key, remoteConnected])

  const retry = useCallback(() => {
    setAttempt((n) => n + 1)
  }, [])

  if (key === null) {
    return { status: 'unsupported', retry }
  }
  if (probe.key === key && probe.attempt === attempt) {
    return { status: probe.status, retry }
  }
  if (environmentId === null) {
    return { status: readLocalMcpCapabilityStatus(), retry }
  }
  if (
    attempt === 0 &&
    !remoteConnected &&
    (remoteVerification === 'unavailable' || remoteVerification === 'blocked')
  ) {
    return { status: 'unreachable', retry }
  }
  return { status: 'checking', retry }
}
