import { isEquivalentPaneKey } from '../pane-key-match'
import type { OrchestrationDb } from '../orchestration-db'

const PRE_BIND_OBSERVATION_STATES: ReadonlySet<string> = new Set([
  'starting',
  'start_unknown',
  'stopping',
  'stop_unknown',
  'abandoned'
])

/** True when another local dispatch or remote attachment owns this pane or already bound this process incarnation. */
function hasCompetingPaneOwner(
  db: OrchestrationDb,
  dispatchId: string,
  terminalHandle: string,
  paneKey: string,
  processIncarnation: string
): boolean {
  const activeLocal = db.dispatchLookup.findActiveDispatchForAssignee(terminalHandle, paneKey)
  if (activeLocal && activeLocal.id !== dispatchId) {
    return true
  }
  const activeRemote = db.remoteStops.findActiveRemoteAttachmentForPane(paneKey)
  if (activeRemote && activeRemote.dispatch_id !== dispatchId) {
    return true
  }
  const latestLocal = db.dispatchLookup.getLatestDispatchForTerminal(terminalHandle, paneKey)
  if (
    latestLocal &&
    latestLocal.id !== dispatchId &&
    latestLocal.process_incarnation === processIncarnation
  ) {
    return true
  }
  const latestRemote = db.remoteStops.findLatestRemoteAttachmentForPane(paneKey)
  return Boolean(
    latestRemote &&
    latestRemote.dispatch_id !== dispatchId &&
    latestRemote.process_incarnation === processIncarnation
  )
}

/** Match owned created-terminal custody for an unbound pre-handover worker without granting bound reporting authority. */
export function matchesPreBindWorkerCustody(
  db: OrchestrationDb,
  params: {
    dispatchId: string
    state: string
    recordedTerminalHandle: string | null
    paneKey: string | null
    processIncarnation: string | null
  }
): boolean {
  if (
    !PRE_BIND_OBSERVATION_STATES.has(params.state) ||
    !params.recordedTerminalHandle ||
    !params.paneKey ||
    !params.processIncarnation
  ) {
    return false
  }
  if (
    hasCompetingPaneOwner(
      db,
      params.dispatchId,
      params.recordedTerminalHandle,
      params.paneKey,
      params.processIncarnation
    )
  ) {
    return false
  }
  const resource = db.workerTerminals.getWorkerTerminalResourceByOwner(params.dispatchId)
  return Boolean(
    resource &&
    resource.ownership_state === 'owned' &&
    resource.release_state !== 'released' &&
    resource.terminal_handle === params.recordedTerminalHandle &&
    resource.pane_key &&
    isEquivalentPaneKey(resource.pane_key, params.paneKey) &&
    resource.process_incarnation &&
    params.processIncarnation === resource.process_incarnation &&
    !db.terminalTransfers.workerTerminalResourceHasIdentityConflict(resource.id)
  )
}

/** Terminal inspection identity check: accepts bound dispatch identity or owned created custody before handover binds it. */
export function isObservedWorkerProcessCurrent(
  db: OrchestrationDb,
  params: {
    dispatchId: string
    paneKey: string | null
    processIncarnation: string | null
  }
): boolean {
  if (db.workerStops.isDispatchProcessCurrent(params)) {
    return true
  }
  const dispatch = db.dispatches.getDispatchContextById(params.dispatchId)
  const worker = db.workerDispatches.getWorkerDispatch(params.dispatchId)
  if (!dispatch || dispatch.assignee_pane_key || dispatch.process_incarnation || !worker) {
    return false
  }
  return matchesPreBindWorkerCustody(db, {
    dispatchId: params.dispatchId,
    state: worker.state,
    recordedTerminalHandle: worker.agent_terminal_handle,
    paneKey: params.paneKey,
    processIncarnation: params.processIncarnation
  })
}

/** Terminal inspection identity check: accepts bound attachment identity or owned created custody before readiness binds it. */
export function isObservedRemoteAttachmentProcessCurrent(
  db: OrchestrationDb,
  params: {
    dispatchId: string
    paneKey: string | null
    processIncarnation: string | null
  }
): boolean {
  if (db.remoteAuthority.isRemoteAttachmentProcessCurrent(params)) {
    return true
  }
  const attachment = db.remoteAttachments.getRemoteDispatchAttachment(params.dispatchId)
  if (!attachment || attachment.pane_key || attachment.process_incarnation) {
    return false
  }
  return matchesPreBindWorkerCustody(db, {
    dispatchId: params.dispatchId,
    state: attachment.state,
    recordedTerminalHandle: attachment.terminal_handle,
    paneKey: params.paneKey,
    processIncarnation: params.processIncarnation
  })
}
