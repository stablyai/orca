/** What one preview or move result asks of the orchestrator's state machine. */
import {
  WSL_MOVE_FINISH_PENDING_DETAIL,
  type WslMovePreview,
  type WslMoveRefusalCode,
  type WslMoveResult
} from '../../../../shared/wsl-move/wsl-move-driver-types'
import type {
  WslMoveOrchestratorParkReason,
  WslMoveOrchestratorState
} from '../../../../shared/wsl-move/wsl-move-orchestrator-types'

/** An in-flight refusal whose earlier move could not be checked is a failed attempt after all. */
const IN_FLIGHT_UNVERIFIABLE = 'wsl_move_already_in_flight_unverifiable'
/** An up-to-date server (any detail) lacking the capability: an update never fixes it, so it never parks as one. */
const HOST_NOT_WSL_LAUNCHED = 'wsl_move_host_not_wsl_launched'
/** The host's commit refused a project whose path it already lists under another project. */
const PATH_CONFLICT = 'orcad_migration_repository_path_conflict:'
/** Enough of the path to find it; the status line truncates the rest. */
const CONFLICT_PATH_LIMIT = 1_024

type Blockers = Extract<WslMoveOrchestratorState, { kind: 'deferred' }>['blockers']

/** What one preview or move result asks of the orchestrator. */
export type WslMoveOutcome =
  | { next: 'start' }
  | { next: 'idle' }
  /** This process already runs the move; a run marked here goes back to waiting. */
  | { next: 'stay' }
  | { next: 'deferred'; blockers: Blockers }
  | { next: 'transient'; reason: string }
  | { next: 'parked'; reason: WslMoveOrchestratorParkReason; conflictPath?: string }
  | { next: 'waiting'; migrationId: string }
  | { next: 'done'; migrationId: string }

function refusalOutcome(
  code: WslMoveRefusalCode,
  preview: WslMovePreview | WslMoveResult
): WslMoveOutcome {
  switch (code) {
    case 'wsl_move_nothing_new':
    case 'wsl_move_unavailable':
      return { next: 'idle' }
    // Retried on the next trigger; an undo that releases parks the distro as declined.
    case 'wsl_move_already_running':
    case 'wsl_move_undo_running':
      return { next: 'stay' }
    case 'wsl_move_terminals_blocked':
      return { next: 'deferred', blockers: 'blockers' in preview ? (preview.blockers ?? []) : [] }
    case 'wsl_move_export_incomplete':
      return { next: 'parked', reason: 'export-incomplete' }
    case 'wsl_move_manifest_too_large':
      return { next: 'parked', reason: 'manifest-too-large' }
    case 'wsl_move_cancelled':
      return { next: 'parked', reason: 'not-now' }
    case 'wsl_move_already_in_flight':
      // With a `detail`, the earlier move was interrupted and its host could not be asked.
      return {
        next: 'transient',
        reason: 'detail' in preview && preview.detail !== undefined ? IN_FLIGHT_UNVERIFIABLE : code
      }
    case 'wsl_move_finished_earlier_move':
      return 'detail' in preview && preview.detail === WSL_MOVE_FINISH_PENDING_DETAIL
        ? { next: 'parked', reason: 'finish-pending' }
        : { next: 'transient', reason: code }
    case 'wsl_move_host_update_required':
      return {
        next: 'transient',
        reason: 'detail' in preview && preview.detail !== undefined ? HOST_NOT_WSL_LAUNCHED : code
      }
    case 'wsl_move_host_unavailable':
    case 'wsl_move_pause_failed':
    case 'wsl_move_scope_changed':
      return { next: 'transient', reason: code }
  }
}

/** A reset the host's path check caused: retrying repeats it, so it parks with the path. */
function pathConflictOutcome(detail: string): WslMoveOutcome | null {
  const at = detail.indexOf(PATH_CONFLICT)
  if (at === -1) {
    return null
  }
  const conflictPath = detail.slice(
    at + PATH_CONFLICT.length,
    at + PATH_CONFLICT.length + CONFLICT_PATH_LIMIT
  )
  return { next: 'parked', reason: 'path-conflict', ...(conflictPath ? { conflictPath } : {}) }
}

export function classifyWslMoveOutcome(result: WslMovePreview | WslMoveResult): WslMoveOutcome {
  switch (result.outcome) {
    case 'ready':
      return result.blockers.length > 0
        ? { next: 'deferred', blockers: result.blockers }
        : { next: 'start' }
    case 'refused':
      return refusalOutcome(result.code, result)
    case 'moved':
      return { next: 'done', migrationId: result.migrationId }
    case 'reset':
      return pathConflictOutcome(result.detail) ?? { next: 'transient', reason: result.detail }
    case 'waiting-for-host':
      return { next: 'waiting', migrationId: result.migrationId }
  }
}
