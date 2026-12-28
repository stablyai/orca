import type { OrcaRuntimeService } from '../../orca-runtime'
import { COORDINATOR_HOST_ID } from '#shared/orchestration/hosts/host-registry-contract'
import type { FleetHostMemory } from '#shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import { parseMemorySnapshotWorktrees } from '#shared/diagnostics/memory-snapshot-worktrees-parse'
import { toPairedMemoryReply } from '../../../memory/memory-snapshot-paired-reply'
import { OrchestrationError } from '../orchestration-error'
import { fleetHostId } from './fleet-owner-gate'

const HOST_MEMORY_TIMEOUT_MS = 8_000

type FleetHostMemoryRuntime = {
  parts: { host: Pick<OrcaRuntimeService['parts']['host'], 'getMemorySnapshot'> }
} & {
  parts: {
    orchestration: Pick<
      OrcaRuntimeService['parts']['orchestration'],
      'resolveOrchestrationWorkerServer' | 'callOrchestrationWorkerServer'
    >
  }
}

/** One host's usage by workspace, as its own diagnostics.memory gives a paired client (terminals only).
 *  Asked only when a person opens it; an unreachable host throws. */
export async function readFleetHostMemory(
  runtime: FleetHostMemoryRuntime,
  params: { host: string }
): Promise<FleetHostMemory> {
  const environmentId = await fleetHostId(runtime, params.host)
  if (environmentId === COORDINATOR_HOST_ID) {
    const snapshot = toPairedMemoryReply(await runtime.parts.host.getMemorySnapshot())
    return { worktrees: parseMemorySnapshotWorktrees(snapshot) }
  }
  try {
    const reply = await runtime.parts.orchestration.callOrchestrationWorkerServer(
      environmentId,
      'diagnostics.memory',
      undefined,
      HOST_MEMORY_TIMEOUT_MS
    )
    return { worktrees: parseMemorySnapshotWorktrees(reply) }
  } catch (error) {
    if (error instanceof OrchestrationError && error.code === 'method_not_found') {
      return { worktrees: null }
    }
    throw error
  }
}
