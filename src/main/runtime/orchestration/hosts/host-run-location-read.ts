import { hostname } from 'node:os'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  executionHostIdOfPtyId,
  resolveHostRunLocation,
  type HostRunLocation,
  type HostRunRegistryFacts
} from '#shared/execution-host/host-run-location'
import { getHostDisplayLabelOverrides } from '#shared/execution-host/host-setting-overrides'
import { readWorkerTerminalHostScope } from '#shared/orchestration/workers/worker-terminal-host-scope'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { getStoredHost } from '../db/hosts/host-registry-store'
import { isWorkerFleetOn } from '../federation/worker-fleet-switch'
import { isFleetDashboardOn } from '../fleet-dashboard/fleet-dashboard-switch'
import { remoteServerName } from '../federation/remote-owned/remote-owned-reads'

export type RunLocationRuntime = {
  parts: {
    orchestration: Pick<
      OrcaRuntimeService['parts']['orchestration'],
      'getOrchestrationDb' | 'resolveOrchestrationWorkerServer'
    >
    host: {
      requireStore?: () => { getSettings(): RunLocationSettings }
      /** The name this Orca already publishes to paired clients (configured, computer name, then hostname). */
      readMachineName?: () => string
    }
  }
}

type RunLocationSettings = Pick<
  Partial<GlobalSettings>,
  'hostSettingOverrides' | 'experimentalFleetDashboard' | 'experimentalWorkerFleet'
>

function settingsOf(runtime: RunLocationRuntime): RunLocationSettings | null {
  try {
    return runtime.parts.host.requireStore?.().getSettings() ?? null
  } catch {
    return null
  }
}

function registryFacts(
  runtime: RunLocationRuntime,
  environmentId: string
): HostRunRegistryFacts | null {
  try {
    const stored = getStoredHost(runtime.parts.orchestration.getOrchestrationDb(), environmentId)
    return stored
      ? { hostClass: stored.hostClass, labels: stored.labels, trust: stored.trust }
      : null
  } catch {
    // No orchestration DB on this Orca: nothing to add to the host's name.
    return null
  }
}

async function readOne(
  runtime: RunLocationRuntime,
  hostId: ExecutionHostId,
  fleet: { on: boolean; coordinator: boolean },
  overrides: ReadonlyMap<ExecutionHostId, string>
): Promise<HostRunLocation> {
  const parsed = parseExecutionHostId(hostId)
  const renamed = overrides.get(hostId)
  if (!parsed || parsed.kind === 'local') {
    return resolveHostRunLocation({
      hostId: LOCAL_EXECUTION_HOST_ID,
      name: renamed ?? runtime.parts.host.readMachineName?.() ?? hostname(),
      isCoordinator: fleet.coordinator
    })
  }
  if (parsed.kind === 'ssh') {
    return resolveHostRunLocation({ hostId, name: renamed ?? parsed.targetId })
  }
  return resolveHostRunLocation({
    hostId,
    name: renamed ?? (await remoteServerName(runtime, parsed.environmentId)),
    registered: fleet.on ? registryFacts(runtime, parsed.environmentId) : null
  })
}

/** Where each host is, for CLI listings; registry facts (class, pool, trust) only while the fleet is on. */
export async function readHostRunLocations(
  runtime: RunLocationRuntime,
  hostIds: Iterable<ExecutionHostId>
): Promise<Map<ExecutionHostId, HostRunLocation>> {
  const coordinator = isFleetDashboardOn(runtime)
  const fleet = { on: coordinator || isWorkerFleetOn(runtime), coordinator }
  const overrides = getHostDisplayLabelOverrides(settingsOf(runtime))
  const unique = [...new Set(hostIds)]
  const read = await Promise.all(unique.map((id) => readOne(runtime, id, fleet, overrides)))
  return new Map(unique.map((id, index) => [id, read[index]]))
}

function locationOf(
  locations: ReadonlyMap<ExecutionHostId, HostRunLocation>,
  hostId: ExecutionHostId
): HostRunLocation {
  return locations.get(hostId) ?? resolveHostRunLocation({ hostId, name: hostId })
}

type TerminalHostFields = { executionHostId?: ExecutionHostId; ptyId: string | null }

function terminalHostId(terminal: TerminalHostFields): ExecutionHostId {
  return (
    terminal.executionHostId ?? executionHostIdOfPtyId(terminal.ptyId) ?? LOCAL_EXECUTION_HOST_ID
  )
}

/** Adds `host` to each terminal row (terminal list/show). */
export async function withTerminalRunLocations<T extends TerminalHostFields>(
  runtime: RunLocationRuntime,
  terminals: readonly T[]
): Promise<(T & { host: HostRunLocation })[]> {
  const locations = await readHostRunLocations(runtime, terminals.map(terminalHostId))
  return terminals.map((terminal) => ({
    ...terminal,
    host: locationOf(locations, terminalHostId(terminal))
  }))
}

type WorkerHostFields = {
  server?: { environmentId: string } | null
  resource?: { hostScope?: string | null } | null
}

function workerHostId(worker: WorkerHostFields): ExecutionHostId {
  if (worker.server?.environmentId) {
    return toRuntimeExecutionHostId(worker.server.environmentId)
  }
  const scope = readWorkerTerminalHostScope(worker.resource?.hostScope)
  return scope.kind === 'remote' && scope.targetId
    ? toSshExecutionHostId(scope.targetId)
    : LOCAL_EXECUTION_HOST_ID
}

/** Adds `host` to each worker-list row: a paired server's workers by its server, the rest by
 *  their terminal's host scope. */
export async function withWorkerRunLocations<Page extends { workers: readonly unknown[] }>(
  runtime: RunLocationRuntime,
  page: Page
): Promise<Page> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker rows are objects; only the optional fields above are read.
  const rows = page.workers as readonly WorkerHostFields[]
  const locations = await readHostRunLocations(runtime, rows.map(workerHostId))
  return {
    ...page,
    workers: rows.map((row) => ({ ...row, host: locationOf(locations, workerHostId(row)) }))
  }
}
