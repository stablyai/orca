import { errorMessage } from '#shared/errors/error-message'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { WorkerStartParams } from '#shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { startRemoteOwnedWorker } from '../../runtime/orchestration/federation/remote-owned/remote-owned-start'
import { linkWorkNeeds } from '../../runtime/orchestration/db/hosts/host-work-needs-store'
import { armWorkUsageSampler } from '../../runtime/orchestration/hosts/work-usage-sampler'
import type { AutomationRunPlacement } from '#shared/automations/automation-runs-on'
import { automationFleetCaller } from './automation-fleet-caller'
import { takeFleetRunSlot } from './automation-fleet-slot'
import { FleetRunNotPlacedError } from './automation-fleet-errors'

export type FleetRunRequest = {
  automationId: string
  runId: string
  /** 1 for the first placement; a re-placement after a lost worker counts up. */
  attempt: number
  title: string
  prompt: string
  agent: string
  /** What the run asks for: a host's name, `class=server`, `pool=<name>` or `any`. */
  on: string
  /** This computer's repository the run works in, by name; the host fetches it through the credential gateway. */
  repo: string
  /** The automation's workspace here, which run history names. */
  workspaceId: string
}

export type FleetRunStarted = { here: true } | { here: false; placement: AutomationRunPlacement }

function receiptIds(receipt: unknown): { dispatchId: string; taskId: string } {
  if (
    receipt &&
    typeof receipt === 'object' &&
    'dispatchId' in receipt &&
    typeof receipt.dispatchId === 'string' &&
    'taskId' in receipt &&
    typeof receipt.taskId === 'string'
  ) {
    return { dispatchId: receipt.dispatchId, taskId: receipt.taskId }
  }
  throw new Error('The fleet worker answered without naming the run it started.')
}

/**
 * Starts one automation run as a worker on a fleet host, the way `worker-start --on` starts one:
 * the same placement (selectors, budgets, quotas, explanation), the same remote start, and logins
 * lent through the credential gateway, never copied there. A selector that let placement choose
 * this computer answers `here`, and the run launches as it would without the fleet.
 */
export async function startFleetRun(
  runtime: OrcaRuntimeService,
  request: FleetRunRequest
): Promise<FleetRunStarted> {
  const caller = automationFleetCaller(request.automationId, request.workspaceId)
  // One key per placement: a retried call finds its first start, a re-placement makes a new one.
  const requestId = `automation-run:${request.runId}:${request.attempt}`
  const values = {
    spec: request.prompt,
    taskTitle: request.title,
    from: caller.address,
    on: request.on,
    agent: request.agent,
    worktree: 'new-top-level',
    repo: request.repo
  }
  let slot: Awaited<ReturnType<typeof takeFleetRunSlot>>
  try {
    slot = await takeFleetRunSlot(runtime, values, caller, requestId)
  } catch (error) {
    throw new FleetRunNotPlacedError(errorMessage(error))
  }
  try {
    if (slot.environmentId === null) {
      return { here: true }
    }
    const receipt = await startRemoteOwnedWorker(
      runtime,
      WorkerStartParams.parse(slot.values),
      { runtime, orchestrationCaller: caller },
      requestId
    )
    const { dispatchId, taskId } = receiptIds(receipt)
    if (slot.key) {
      linkWorkNeeds(runtime.parts.orchestration.getOrchestrationDb(), slot.key, { dispatchId })
      armWorkUsageSampler(runtime)
    }
    const server = await runtime.parts.orchestration.resolveOrchestrationWorkerServer(
      slot.environmentId
    )
    return {
      here: false,
      placement: {
        host: server.name,
        environmentId: slot.environmentId,
        on: request.on,
        taskId,
        dispatchId,
        attempt: request.attempt,
        ...(slot.why ? { why: slot.why } : {})
      }
    }
  } finally {
    slot.release()
  }
}
