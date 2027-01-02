import type { DisplacedCoordinator } from '#shared/orchestration/displaced-coordinator'
import { RUN_COORDINATOR_NOTICE_SENDER } from '#shared/orchestration/mailbox/background-wake-sender'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { RunRow } from '../../../../orchestration/db/orchestration-records'
import type { TerminalRecordsPart } from '../../../../terminal/records/terminal-records-part'
import type { PtyRegistryPart } from '../../../../terminal/lifecycle/pty-registry-part'
import {
  mailboxAddressOf,
  runBoundToCoordinator,
  runCoordinatorKey,
  type OrchestrationCoordinatorKey
} from '../../../../orchestration/addressing/orchestration-caller-identity'
import { observeChatAssignee } from '../../../../orchestration/workers/lifecycle/chat-assignee'

export type CoordinatorLivenessRuntime = {
  parts: {
    records: Pick<TerminalRecordsPart, 'getLiveTerminalPaneKey' | 'getTerminalHandleForPaneKey'>
    registry: Pick<PtyRegistryPart, 'getTerminalLivenessVerdict'>
  }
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
  const now = currentCoordinator(runtime, db, previous)
  return {
    address: now.key.terminalHandle ?? address,
    consumerGeneration: before.consumer_generation,
    liveness: now.liveness
  }
}

/** Who a coordinator key names now: the stored key while its handle is live, when it names a chat,
 *  or when its pane holds no terminal; otherwise the terminal its pane holds. */
export function currentCoordinator(
  runtime: CoordinatorLivenessRuntime,
  db: OrchestrationDb,
  stored: OrchestrationCoordinatorKey
): { key: OrchestrationCoordinatorKey; liveness: DisplacedCoordinator['liveness'] } {
  const liveness = coordinatorLiveness(runtime, db, stored)
  // A pane restarted in place still coordinates its Run, under a new handle.
  const paneHandle =
    liveness !== 'live' && stored.orcaSessionId === null && stored.paneKey !== null
      ? runtime.parts.records.getTerminalHandleForPaneKey(stored.paneKey)
      : null
  if (paneHandle === null) {
    return { key: stored, liveness }
  }
  const key = { ...stored, terminalHandle: paneHandle }
  return { key, liveness: coordinatorLiveness(runtime, db, key) }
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
    runtime.parts.records.getLiveTerminalPaneKey(terminalHandle) !== null
  ) {
    return 'live'
  }
  return verdict?.status ?? 'unverifiable'
}

/** The mailbox address of the terminal or chat coordinating `run` now; null when it has none. */
export function currentCoordinatorAddress(
  runtime: CoordinatorLivenessRuntime,
  db: OrchestrationDb,
  run: RunRow
): string | null {
  return mailboxAddressOf(currentCoordinator(runtime, db, runCoordinatorKey(run)).key)
}

const DISPLACED_COORDINATOR_NOTICE_ID_PREFIX = 'msg_run_displaced_'

/** Leaves a passive direct-mailbox notice for a live displaced coordinator without waking it. */
export function notifyDisplacedCoordinator(
  db: OrchestrationDb,
  runId: string,
  consumerGeneration: number,
  caller: OrchestrationCoordinatorKey,
  previous: DisplacedCoordinator | undefined
): void {
  if (previous?.liveness !== 'live') {
    return
  }
  const id = `${DISPLACED_COORDINATOR_NOTICE_ID_PREFIX}${runId}_g${consumerGeneration}`
  const newCoordinator = mailboxAddressOf(caller) ?? 'another coordinator'
  try {
    if (db.inbox.getMessageById(id)) {
      return
    }
    db.messages.insertMessage({
      id,
      from: RUN_COORDINATOR_NOTICE_SENDER,
      to: previous.address,
      type: 'status',
      priority: 'normal',
      orcaAuthored: 'run-coordinator-notice',
      subject: `Run ${runId} coordinator changed`,
      body: `${newCoordinator} took over Run ${runId} at consumer generation ${consumerGeneration} (replacing generation ${previous.consumerGeneration}). No reply is needed; check with the user if this was not a planned handoff.`,
      payload: JSON.stringify({
        kind: 'run_coordinator_displaced',
        runId,
        previousConsumerGeneration: previous.consumerGeneration,
        consumerGeneration,
        newCoordinator
      })
    })
  } catch (error) {
    console.warn('[orchestration] failed to notify displaced coordinator', runId, error)
  }
}
