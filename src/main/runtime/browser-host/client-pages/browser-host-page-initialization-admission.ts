import { BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY } from '#shared/browser/client-hosting/browser-client-host-protocol'
import type { BrowserHostLeaseState } from '../leases/browser-host-lease-records'
import type { BrowserHostPagePlacementRegistry } from '../reconciliation/browser-host-page-placement'
import type {
  Initialization,
  InitializationRecord,
  InitializationAdmission,
  BrowserHostPageInitializationInput,
  InitializationDisposition
} from './browser-host-page-initialization-records'
import {
  sameInitializationPlacement,
  currentInitializationRequest
} from './browser-host-page-initialization-records'

export type InitializationAdmissionOwner = {
  records: Map<string, InitializationRecord>
  removeRecord(record: InitializationRecord): void
  join(state: BrowserHostLeaseState, record: InitializationRecord): void
  placements: BrowserHostPagePlacementRegistry
  requireState(state: BrowserHostLeaseState): void
  observer(
    state: BrowserHostLeaseState,
    input: BrowserHostPageInitializationInput
  ): InitializationAdmission
  cancelOperation(operation: Initialization): void
  releaseAdmission(admission: InitializationAdmission): void
  enqueue(record: InitializationRecord, admission: InitializationAdmission): void
  resume(state: BrowserHostLeaseState): void
  startClosedCleanup(
    record: InitializationRecord,
    state: BrowserHostLeaseState,
    releaseGrant?: () => void
  ): void
}

export function admitInitialization(
  owner: InitializationAdmissionOwner,
  state: BrowserHostLeaseState,
  input: BrowserHostPageInitializationInput
): InitializationDisposition {
  owner.requireState(state)
  if (!state.lease.hostCapabilities.includes(BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY)) {
    throw new Error('browser_client_page_initialization_unsupported')
  }
  if (input.signal?.aborted || !input.isCurrent()) {
    return 'stale'
  }
  let record = owner.records.get(input.browserPageId)
  if (record && record.pairedDeviceId !== state.lease.pairedDeviceId) {
    return 'stale'
  }
  if (record?.legacyAttempt) {
    return 'stale'
  }
  if (record?.closed) {
    owner.join(state, record)
    record.observer = owner.observer(state, input)
    owner.resume(state)
    return 'closed'
  }
  if (record && !sameInitializationPlacement(record.expected, input.expected)) {
    return 'stale'
  }
  const requested = !input.replace && currentInitializationRequest(record, state)
  if (requested) {
    input = { ...input, url: requested.input.url, deferred: requested.input.deferred }
  }
  if (record) {
    owner.join(state, record)
  }
  if (record?.stopped && record.scope === state && !record.authorityRetired && !input.replace) {
    owner.join(state, record)
    return 'joined-existing'
  }
  const operation = record?.operation
  if (operation && !input.replace && servesConnection(operation, state)) {
    record!.observer = owner.observer(state, input)
    return 'joined-existing'
  }
  if (operation) {
    owner.cancelOperation(operation)
  }
  if (record?.successor) {
    owner.releaseAdmission(record.successor)
  }
  const admission = owner.observer(state, input)
  admission.reservation = owner.placements.reserveNewClientPage(
    input.browserPageId,
    state.lease,
    input.pageHostGeneration
  )
  if (!record) {
    record = {
      ...initializationRecordIdentity(state, input),
      closed: false,
      authorityRetired: false,
      scope: state,
      target: input.previous
    }
    owner.records.set(input.browserPageId, record)
  }
  record.releaseCleanup ??= owner.placements.claimClientPageCleanup(input.browserPageId)
  owner.join(state, record)
  releaseAdmissionOnAbort(owner, record, admission)
  record.observer = admission
  record.stopped = false
  try {
    input.claim?.()
  } catch (error) {
    owner.releaseAdmission(admission)
    if (!operation) {
      record.releaseCleanup?.()
      owner.removeRecord(record)
    }
    throw error
  }
  if (operation) {
    record.successor = admission
    input.changed?.()
    owner.resume(state)
    return 'successor-pending'
  }
  startInitialization(owner, record, admission)
  input.changed?.()
  return 'queued'
}

function servesConnection(operation: Initialization, state: BrowserHostLeaseState): boolean {
  return (
    operation.admission.state === state &&
    operation.admission.connectionToken === state.connectionToken &&
    !operation.controller.signal.aborted
  )
}

function initializationRecordIdentity(
  state: BrowserHostLeaseState,
  input: BrowserHostPageInitializationInput
) {
  return {
    browserPageId: input.browserPageId,
    browserProfileId: input.browserProfileId,
    workspaceId: input.workspaceId,
    expected: input.expected,
    pairedDeviceId: state.lease.pairedDeviceId,
    browserHostClientId: state.lease.browserHostClientId
  }
}

/** The caller's abort ends this request, whether it still waits or already runs. */
function releaseAdmissionOnAbort(
  owner: InitializationAdmissionOwner,
  record: InitializationRecord,
  admission: InitializationAdmission
): void {
  const { signal } = admission.input
  const abort = (): void => {
    if (record.successor === admission) {
      record.successor = undefined
      owner.releaseAdmission(admission)
    }
    if (record.operation?.admission === admission) {
      owner.cancelOperation(record.operation)
    }
  }
  admission.removeAbort = () => signal?.removeEventListener('abort', abort)
  signal?.addEventListener('abort', abort, { once: true })
}

function startInitialization(
  owner: InitializationAdmissionOwner,
  record: InitializationRecord,
  admission: InitializationAdmission
): void {
  const { state, input } = admission
  if (record.authorityRetired) {
    record.target = undefined
  }
  record.browserHostClientId = state.lease.browserHostClientId
  record.authorityRetired = false
  record.target ??= input.previous
  record.targetExecutionHostKey ??= input.previous?.executionHostKey
  owner.enqueue(record, admission)
}

export function retireUnpublishedInitialization(
  owner: InitializationAdmissionOwner,
  state: BrowserHostLeaseState,
  input: BrowserHostPageInitializationInput,
  cleanup?: { executionHostKey: string; releaseGrant(): void }
): void {
  const placement = input.expected
  const record: InitializationRecord = {
    ...initializationRecordIdentity(state, input),
    closed: true,
    authorityRetired: false,
    scope: state,
    targetExecutionHostKey: cleanup?.executionHostKey,
    target: {
      ...placement,
      authorityRuntimeId: state.lease.authorityRuntimeId,
      authorityEpoch: state.lease.authorityEpoch
    }
  }
  if (owner.records.has(input.browserPageId)) {
    throw new Error('browser_page_reconciliation_reservation_pending')
  }
  if (state.commandLedger?.isClosed()) {
    cleanup?.releaseGrant()
    return
  }
  record.releaseCleanup = owner.placements.claimClientPageCleanup(input.browserPageId)
  owner.records.set(input.browserPageId, record)
  owner.join(state, record)
  owner.startClosedCleanup(record, state, cleanup?.releaseGrant)
}
