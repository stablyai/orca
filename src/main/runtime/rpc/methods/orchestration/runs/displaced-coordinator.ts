import type { DisplacedCoordinator } from '../../../../../../shared/orchestration/displaced-coordinator'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { RunRow } from '../../../../orchestration/db/orchestration-records'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { PtyRegistryPart } from '../../../../terminal/lifecycle/pty-registry-part'
import {
  mailboxAddressOf,
  runBoundToCoordinator,
  runCoordinatorKey,
  type OrchestrationCoordinatorKey
} from '../../../../orchestration/addressing/orchestration-caller-identity'
import { observeChatAssignee } from '../../../../orchestration/workers/lifecycle/chat-assignee'

type CoordinatorLivenessRuntime = Pick<OrcaRuntimeService, 'getLiveTerminalPaneKey'> & {
  parts: { registry: Pick<PtyRegistryPart, 'getTerminalLivenessVerdict'> }
}

/** The other coordinator `before` was bound to; undefined when it had none or `caller` held it. */
export function describeDisplacedCoordinator(
  runtime: CoordinatorLivenessRuntime,
  db: OrchestrationDb,
  before: RunRow | undefined,
  caller: OrchestrationCoordinatorKey
): DisplacedCoordinator | undefined {
  if (!before || runBoundToCoordinator(before, caller)) {
    return undefined
  }
  const previous = runCoordinatorKey(before)
  const address = mailboxAddressOf(previous)
  // A terminal moved to another pane keeps its handle.
  if (address === null || address === mailboxAddressOf(caller)) {
    return undefined
  }
  return {
    address,
    consumerGeneration: before.consumer_generation,
    liveness: coordinatorLiveness(runtime, db, previous)
  }
}

function coordinatorLiveness(
  runtime: CoordinatorLivenessRuntime,
  db: OrchestrationDb,
  { orcaSessionId, terminalHandle }: OrchestrationCoordinatorKey
): DisplacedCoordinator['liveness'] {
  if (orcaSessionId !== null) {
    return observeChatAssignee(orcaSessionId, db).status
  }
  if (terminalHandle === null) {
    return 'unverifiable'
  }
  const verdict = runtime.parts.registry.getTerminalLivenessVerdict(terminalHandle)
  // A pane whose host lost contact keeps its key, so the verdict decides first.
  if (
    verdict?.status !== 'unverifiable' &&
    runtime.getLiveTerminalPaneKey(terminalHandle) !== null
  ) {
    return 'live'
  }
  return verdict?.status ?? 'unverifiable'
}
