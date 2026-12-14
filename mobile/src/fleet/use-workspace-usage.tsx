import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useHostClient } from '../transport/connection/host-client-hooks'
import { hostInstallationId } from '../host-descriptors/direct-pairing-installations'
import { startRuntimeStatusProbe } from '../transport/connection/runtime-status-probe'
import {
  FLEET_DASHBOARD_RUNTIME_CAPABILITY,
  FLEET_HOST_MEMORY_RUNTIME_CAPABILITY
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import { useMobileFleet } from './use-mobile-fleet'
import { useMobileHostsMemory, type FleetHostMemoryState } from './use-mobile-fleet-host-memory'
import {
  withoutDuplicateHosts,
  workspaceUsageTargets,
  type WorkspaceUsageScope,
  type WorkspaceUsageTarget
} from './workspace-usage-scope'

/** A listed host and what the page knows of its usage. */
export type WorkspaceUsageRow = Omit<WorkspaceUsageTarget, 'read'> & { state: FleetHostMemoryState }

type ComputerReading = {
  rows: readonly WorkspaceUsageRow[]
  refreshing: boolean
  refresh: () => Promise<void>
}

/** A paired computer the phone knows, by the name the phone gives it. */
export type WorkspaceUsageSource = { id: string; name: string }

/** Usage by workspace for `scope`, read through each paired computer by the existing usage hooks.
 *  Render `readers`: one hidden reader per computer, as each has its own connection. */
export function useWorkspaceUsage(
  scope: WorkspaceUsageScope,
  computers: readonly WorkspaceUsageSource[],
  /** False while hidden: nothing is read or subscribed, and the last readings stay. */
  active: boolean
): {
  readers: ReactNode
  rows: WorkspaceUsageRow[]
  refreshing: boolean
  refresh: () => Promise<void>
} {
  const [readings, setReadings] = useState<Readonly<Record<string, ComputerReading>>>({})
  const report = useCallback((id: string, reading: ComputerReading) => {
    setReadings((prev) => ({ ...prev, [id]: reading }))
  }, [])
  const inScope = computers.filter((c) => scope.kind === 'all' || c.id === scope.hostId)
  const shown = inScope.flatMap((c) => readings[c.id] ?? [])
  const scopeHostId = scope.kind === 'host' ? scope.hostId : null
  const refreshAll = useRef<() => Promise<void>>(async () => {})
  useEffect(() => {
    refreshAll.current = async () => {
      await Promise.all(shown.map((reading) => reading.refresh()))
    }
  })
  const refresh = useCallback(() => refreshAll.current(), [])
  return {
    readers: inScope.map((computer) => (
      <ComputerUsageReader
        key={computer.id}
        id={computer.id}
        name={computer.name}
        scopeHostId={scopeHostId}
        active={active}
        report={report}
      />
    )),
    rows: withoutDuplicateHosts(
      inScope.flatMap(
        (computer): readonly WorkspaceUsageRow[] =>
          readings[computer.id]?.rows ?? [
            {
              key: `${computer.id}:own`,
              name: computer.name,
              via: null,
              identity: null,
              sample: null,
              history: null,
              state: { kind: 'loading' }
            }
          ]
      )
    ),
    refreshing: shown.some((reading) => reading.refreshing),
    refresh
  }
}

type ProbedStatus = { capabilities: readonly string[]; installationId: string | null }

/** What a connected computer's status says of it; null until it answers. */
function useProbedStatus(client: RpcClient | null): ProbedStatus | null {
  const [answer, setAnswer] = useState<ProbedStatus | null>(null)
  useEffect(() => {
    if (!client) {
      return undefined
    }
    return startRuntimeStatusProbe(client, (status) =>
      setAnswer({
        capabilities: status?.capabilities ?? [],
        installationId: status?.hostDescriptor?.installationId ?? null
      })
    )
  }, [client])
  // The last answer outlives a disconnect, so the computer's fleet hosts stay listed as unreachable.
  return answer
}

function ComputerUsageReader(props: {
  id: string
  name: string
  /** null: every host; else only this computer's own usage. */
  scopeHostId: string | null
  active: boolean
  report: (id: string, reading: ComputerReading) => void
}): null {
  const { id, name, scopeHostId, active, report } = props
  const { client, state } = useHostClient(id)
  const connected = client !== null && state === 'connected'
  const connecting = state === 'connecting' || state === 'handshaking' || state === 'reconnecting'
  // Asked on one computer's page too: its Fleet reports the computer's own CPU, memory and disk.
  const status = useProbedStatus(connected ? client : null)
  // A computer seen this launch keeps its identity offline, so a coordinator's copy of it stays hidden.
  const installationId = status?.installationId ?? hostInstallationId(id)
  const fleetOn =
    status !== null &&
    status.capabilities.includes(FLEET_DASHBOARD_RUNTIME_CAPABILITY) &&
    status.capabilities.includes(FLEET_HOST_MEMORY_RUNTIME_CAPABILITY)
  const fleet = useMobileFleet(fleetOn && active ? client : null, connected)
  const fleetHosts = fleetOn ? (fleet.snapshot?.hosts.items ?? null) : null
  const targets = useMemo(
    () =>
      workspaceUsageTargets(
        scopeHostId === null ? { kind: 'all' } : { kind: 'host', hostId: scopeHostId },
        { id, name, connected, installationId, fleetHosts }
      ),
    [connected, fleetHosts, id, installationId, name, scopeHostId]
  )
  const reads = targets.flatMap((target) =>
    target.read ? [{ key: target.key, read: target.read }] : []
  )
  const memory = useMobileHostsMemory(connected && active ? client : null, reads)
  const { stateOf, refreshing, refresh } = memory
  const rows = useMemo(
    () =>
      targets.map(({ read, ...target }): WorkspaceUsageRow => ({
        ...target,
        state: read
          ? stateOf(target.key)
          : !connected && connecting
            ? { kind: 'loading' }
            : { kind: 'offline' }
      })),
    [connected, connecting, stateOf, targets]
  )
  useEffect(() => {
    report(id, { rows, refreshing, refresh })
  }, [id, refresh, refreshing, report, rows])
  return null
}
