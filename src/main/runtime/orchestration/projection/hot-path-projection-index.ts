import type { DispatchContextRow, RunRow } from '../db/orchestration-records'
import type { WorkerTerminalResourceRow } from '../terminal-authority/release/worker-terminal-ownership'
import { isStructuredWorkerHandle } from '../../../../shared/orchestration/workers/structured-worker-handle'
import { structuredWorkerProcessIncarnation } from '../terminal-authority/structured-sessions/structured-worker-identity'

export type HotPathRunEntry = Pick<
  RunRow,
  | 'id'
  | 'coordinator_handle'
  | 'coordinator_orca_session_id'
  | 'coordinator_orca_session_id_generation'
  | 'consumer_generation'
>

export type HotPathPaneWorkerAuthority = {
  paneKey: string
  dispatchId: string
  terminalHandle: string
  ownershipState: WorkerTerminalResourceRow['ownership_state']
}

export function isChatCoordinatedRun(run: RunRow): boolean {
  return (
    run.legacy === 0 &&
    ((run.coordinator_handle === null && run.coordinator_orca_session_id !== null) ||
      isStructuredWorkerHandle(run.coordinator_handle))
  )
}

export function isLiveTerminal(terminal: WorkerTerminalResourceRow): boolean {
  return terminal.ownership_state !== 'released' && terminal.release_state !== 'released'
}

export function structuredSessionFromTerminal(terminal: WorkerTerminalResourceRow): string | null {
  if (!terminal.process_incarnation || !isStructuredWorkerHandle(terminal.terminal_handle)) {
    return null
  }
  const prefix = structuredWorkerProcessIncarnation('')
  return terminal.process_incarnation.startsWith(prefix)
    ? terminal.process_incarnation.slice(prefix.length)
    : null
}

export function indexActiveDispatchMaps(
  dispatch: DispatchContextRow,
  byId: Map<string, DispatchContextRow>,
  byHandle: Map<string, DispatchContextRow>,
  byPaneKey: Map<string, DispatchContextRow>
): void {
  byId.set(dispatch.id, dispatch)
  if (dispatch.assignee_handle) {
    byHandle.set(dispatch.assignee_handle, dispatch)
  }
  if (dispatch.assignee_pane_key) {
    byPaneKey.set(dispatch.assignee_pane_key, dispatch)
  }
}

export function unindexActiveDispatchMaps(
  dispatchId: string,
  byId: Map<string, DispatchContextRow>,
  byHandle: Map<string, DispatchContextRow>,
  byPaneKey: Map<string, DispatchContextRow>
): void {
  const previous = byId.get(dispatchId)
  if (!previous) {
    return
  }
  byId.delete(dispatchId)
  if (previous.assignee_handle && byHandle.get(previous.assignee_handle)?.id === dispatchId) {
    byHandle.delete(previous.assignee_handle)
  }
  if (previous.assignee_pane_key && byPaneKey.get(previous.assignee_pane_key)?.id === dispatchId) {
    byPaneKey.delete(previous.assignee_pane_key)
  }
}
