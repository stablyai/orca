import type { BrowserHostLeaseState } from '../leases/browser-host-lease-records'
import type { InitializationTransactionAuthority } from './browser-host-page-initialization-transaction'
import type {
  Initialization,
  InitializationOutcome,
  InitializationAdmission,
  InitializationRecord,
  InitializationQueue
} from './browser-host-page-initialization-records'
import {
  sameInitializationPlacement,
  initializationCleanupServesCurrentDemand,
  sameInitializationTarget,
  notifyInitialization
} from './browser-host-page-initialization-records'

type InitializationSettlementOwner = {
  authority: Omit<InitializationTransactionAuthority, 'current'>
  removeRecord(record: InitializationRecord): void
  completed(record: InitializationRecord, outcome: InitializationOutcome): void
  queues: Map<symbol, InitializationQueue>
  retireLease(state: BrowserHostLeaseState): void
  clean(operation: Initialization): void
  releaseAdmission(admission: InitializationAdmission): void
  enqueue(record: InitializationRecord, admission: InitializationAdmission): void
  schedule(token: symbol, queue: InitializationQueue): void
}

export function settleInitialization(
  operation: Initialization,
  outcome: InitializationOutcome,
  owner: InitializationSettlementOwner
): void {
  operation.executing = false
  const { record, admission } = operation
  if (operation.detached || record.operation !== operation) {
    return
  }
  if (admission.state.commandLedger?.isClosed()) {
    owner.retireLease(admission.state)
    return
  }
  if (outcome === 'cleanup-unknown') {
    notifyInitialization(record, outcome)
    if (
      operation.cleanupRequested === admission.state.connectionToken &&
      !initializationCleanupServesCurrentDemand(operation)
    ) {
      owner.clean(operation)
    }
    return
  }
  if (record.closed) {
    const placement = owner.authority.placements.getPlacement(record.browserPageId)
    if (placement && sameInitializationPlacement(placement, record.expected)) {
      owner.authority.retirePlacement(record.browserPageId, placement)
    }
  }
  owner.releaseAdmission(admission)
  operation.releaseGrant?.()
  operation.releaseGrant = undefined
  record.operation = undefined
  const queue = owner.queues.get(admission.state.token)
  if (operation.running && queue) {
    queue.active -= 1
  }
  const successor = record.successor
  record.successor = undefined
  if (successor && canStartSuccessor(record, successor)) {
    startSuccessor(operation, successor, owner)
  } else {
    if (successor) {
      owner.releaseAdmission(successor)
    }
    finishInitialization(operation, record.closed ? 'disposed' : outcome, owner)
  }
  if (queue) {
    owner.schedule(admission.state.token, queue)
  }
}

function canStartSuccessor(
  record: InitializationRecord,
  { state, connectionToken, input }: InitializationAdmission
): boolean {
  return (
    !record.closed &&
    !input.signal?.aborted &&
    connectionToken === state.connectionToken &&
    input.isCurrent()
  )
}

function startSuccessor(
  { record, retiredTarget }: Initialization,
  successor: InitializationAdmission,
  owner: InitializationSettlementOwner
): void {
  record.browserHostClientId = successor.state.lease.browserHostClientId
  record.authorityRetired = false
  // A page this operation already closed must not become a target again.
  if (!record.target && !sameInitializationTarget(successor.input.previous, retiredTarget)) {
    record.target = successor.input.previous
  }
  owner.enqueue(record, successor)
}

/** Reports the outcome; the record stays only while something is left to close, continue or resume. */
function finishInitialization(
  operation: Initialization,
  outcome: InitializationOutcome,
  owner: InitializationSettlementOwner
): void {
  const { record } = operation
  owner.completed(record, outcome)
  notifyInitialization(record, outcome)
  record.observer = undefined
  if (record.target) {
    return
  }
  record.releaseCleanup?.()
  record.releaseCleanup = undefined
  if (!record.closed && operation.preserveContinuation?.()) {
    record.authorityRetired = true
    record.scope = undefined
  } else if (!record.stopped) {
    owner.removeRecord(record)
  }
}
