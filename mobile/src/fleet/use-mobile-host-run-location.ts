import { useContext, useEffect, useState } from 'react'
import { useHostClient } from '../transport/connection/host-client-hooks'
import { useHostProfile } from '../host-catalog/use-host-profile'
import { useOptionalHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { WorkspaceServerContext } from '../worktree/execution-hosts/workspace-server-context'
import * as z from 'zod'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'
import {
  HOST_CLASSES,
  HOST_TRUST_TIERS
} from '../../../src/shared/orchestration/hosts/host-registry-contract'
import { FLEET_DASHBOARD_RUNTIME_CAPABILITY } from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import {
  resolveHostRunLocation,
  type HostRunLocation,
  type HostRunRegistryFacts
} from '../../../src/shared/execution-host/host-run-location'

const REGISTRY_REFRESH_MS = 60_000

// Only what the session header's host chip reads of the coordinator's host registry.
const fleetHostRegistryRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.host-list',
    method: 'orchestration.hostList',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'host-list',
      z.object({
        hosts: z.array(
          z
            .object({
              environmentId: z.string(),
              hostClass: z.enum(HOST_CLASSES),
              labels: z.record(z.string(), z.string()),
              trust: z.enum(HOST_TRUST_TIERS)
            })
            .passthrough()
        )
      })
    )
  })
)

/** The paired desktop's registry entry for one of its servers, re-read once a minute. */
function useRegistryFacts(
  hostId: string,
  environmentId: string | null,
  enabled: boolean
): HostRunRegistryFacts | null {
  const { client, state } = useHostClient(enabled && environmentId ? hostId : undefined)
  const [facts, setFacts] = useState<HostRunRegistryFacts | null>(null)
  useEffect(() => {
    if (!client || state !== 'connected' || !environmentId) {
      setFacts(null)
      return
    }
    let live = true
    const read = () =>
      fleetHostRegistryRead.request(client, {}).then(
        (reply) => {
          if (!live) {
            return
          }
          try {
            const host = fleetHostRegistryRead
              .interpret(reply)
              .hosts.find((entry) => entry.environmentId === environmentId)
            setFacts(
              host ? { hostClass: host.hostClass, labels: host.labels, trust: host.trust } : null
            )
          } catch {
            setFacts(null)
          }
        },
        () => {
          // An older desktop or a closed fleet: the chip keeps the server's own name and kind.
          if (live) {
            setFacts(null)
          }
        }
      )
    void read()
    const timer = setInterval(read, REGISTRY_REFRESH_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [client, state, environmentId])
  return facts
}

/** Where the open session runs, as its desktop names it; null while that desktop's Fleet is off. */
export function useMobileHostRunLocation(hostId: string): HostRunLocation | null {
  const server = useContext(WorkspaceServerContext)
  const gates = useOptionalHostProtocolGates()
  const desktopCapabilities = server ? server.desktopCapabilities : (gates?.hostCapabilities ?? [])
  const fleetOn = desktopCapabilities.includes(FLEET_DASHBOARD_RUNTIME_CAPABILITY)
  const hostIdOfRoute = useWorkspaceExecutionHost() ?? LOCAL_EXECUTION_HOST_ID
  const parsed = parseExecutionHostId(hostIdOfRoute)
  const environmentId = parsed?.kind === 'runtime' ? parsed.environmentId : null
  const profile = useHostProfile(hostId)
  const registered = useRegistryFacts(hostId, environmentId, fleetOn)
  if (!fleetOn) {
    return null
  }
  if (!parsed || parsed.kind === 'local') {
    // The paired desktop itself, whose Fleet is on: the coordinator.
    return resolveHostRunLocation({
      hostId: LOCAL_EXECUTION_HOST_ID,
      name: profile?.name ?? '',
      isCoordinator: true
    })
  }
  return resolveHostRunLocation({
    hostId: parsed.id,
    name: server?.name ?? (parsed.kind === 'ssh' ? parsed.targetId : (environmentId ?? '')),
    registered
  })
}
