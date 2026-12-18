import { isEquivalentPaneKey } from '../pane-key-match'
import type { OrchestrationDb } from '../orchestration-db'

const PRE_BIND_OBSERVATION_STATES: ReadonlySet<string> = new Set([
  'starting',
  'start_unknown',
  'stopping',
  'stop_unknown',
  'abandoned'
])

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
  // Fence pre-bind custody against any other active local or remote owner of the same pane.
  const activeLocal = db.findActiveDispatchForAssignee(
    params.recordedTerminalHandle,
    params.paneKey
  )
  if (activeLocal && activeLocal.id !== params.dispatchId) {
    return false
  }
  const activeRemote = db.findActiveRemoteAttachmentForPane(params.paneKey)
  if (activeRemote && activeRemote.dispatch_id !== params.dispatchId) {
    return false
  }
  const resource = db.getWorkerTerminalResourceByOwner(params.dispatchId)
  return Boolean(
    resource &&
    resource.ownership_state === 'owned' &&
    resource.release_state !== 'released' &&
    resource.terminal_handle === params.recordedTerminalHandle &&
    resource.pane_key &&
    isEquivalentPaneKey(resource.pane_key, params.paneKey) &&
    resource.process_incarnation &&
    params.processIncarnation === resource.process_incarnation
  )
}

/** Terminal inspection identity check: accepts bound dispatch identity or owned created custody before handover binds it. */
export function isObservedWorkerProcessCurrent(
  this: OrchestrationDb,
  params: {
    dispatchId: string
    paneKey: string | null
    processIncarnation: string | null
  }
): boolean {
  if (this.isDispatchProcessCurrent(params)) {
    return true
  }
  const dispatch = this.getDispatchContextById(params.dispatchId)
  const worker = this.getWorkerDispatch(params.dispatchId)
  if (!dispatch || dispatch.assignee_pane_key || dispatch.process_incarnation || !worker) {
    return false
  }
  return matchesPreBindWorkerCustody(this, {
    dispatchId: params.dispatchId,
    state: worker.state,
    recordedTerminalHandle: worker.agent_terminal_handle,
    paneKey: params.paneKey,
    processIncarnation: params.processIncarnation
  })
}
