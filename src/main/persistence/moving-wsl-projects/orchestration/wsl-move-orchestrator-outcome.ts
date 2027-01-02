/** What one preview or move result asks of the orchestrator's state machine. */
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import {
  WSL_MOVE_EARLIER_MOVE_WAITS_DETAIL,
  WSL_MOVE_FINISH_PENDING_DETAIL,
  WSL_MOVE_TEXT_NOT_KEPT_DETAIL,
  WSL_MOVE_THREW_AFTER_PAUSE,
  type WslMoveBlocker,
  type WslMovePreview,
  type WslMoveRefusalCode,
  type WslMoveRefusedProject,
  type WslMoveResult
} from '#shared/wsl-move/wsl-move-driver-types'
import {
  WSL_MOVE_NOTICE_SKIPPED_MAX,
  WSL_MOVE_NOTICE_SKIPPED_REASONS,
  WSL_MOVE_OPEN_TERMINAL_NAME_MAX,
  WSL_MOVE_OPEN_TERMINALS_MAX,
  type WslMoveNoticeSkipped,
  type WslMoveOpenTerminals,
  type WslMoveOrchestratorParkReason,
  type WslMoveOrchestratorState
} from '#shared/wsl-move/wsl-move-orchestrator-types'

import { wslHostNotAtFault, type WslMoveThrough } from './wsl-move-orchestrator-failing'
import { wslMoveOnlyChanged } from './wsl-move-orchestrator-failures'

/** An in-flight refusal whose earlier move could not be checked is a failed attempt after all. */
const IN_FLIGHT_UNVERIFIABLE = 'wsl_move_already_in_flight_unverifiable'
/** An up-to-date server (any detail) lacking the capability: an update never fixes it, so it never parks as one. */
export const HOST_NOT_WSL_LAUNCHED = 'wsl_move_host_not_wsl_launched'
/** The host's commit refused a project whose path it already lists under another project. */
const PATH_CONFLICT = 'orcad_migration_repository_path_conflict:'
/** Enough of the path to find it; the status line truncates the rest. */
const CONFLICT_PATH_LIMIT = 1_024

type Blockers = Extract<WslMoveOrchestratorState, { kind: 'deferred' }>['blockers']

/** What one preview or move result asks of the orchestrator. */
export type WslMoveOutcome =
  | { next: 'start' }
  /** `settled`: the host said nothing is new, so `skipped` is all that stays (none when absent). */
  | ({ next: 'idle'; settled?: true } & WslMoveOutcomeSkipped)
  /** This process already runs the move; a run marked here goes back to waiting. */
  | { next: 'stay' }
  | { next: 'deferred'; blockers: Blockers }
  /** `undone`: the refusal proves the pause was undone, so a first failure may retry soon. */
  /** `excused`: the distro was stopped, or the user's own doing or open work was in the way. */
  | {
      next: 'transient'
      reason: string
      error?: string
      detail?: string
      openTerminals?: WslMoveOpenTerminals
      openTerminalsMore?: number
      undone?: true
      excused?: true
    }
  | { next: 'parked'; reason: WslMoveOrchestratorParkReason; conflictPath?: string }
  /** `later`: how many projects wait for the next move, as one could not carry them all. */
  | ({ next: 'waiting'; migrationId: string; later?: number } & WslMoveOutcomeSkipped)
  | ({ next: 'done'; migrationId: string; later?: number } & WslMoveOutcomeSkipped)
  | { next: 'distro-replaced' }

/** The projects a move left on this computer, as its notice keeps them. */
type WslMoveOutcomeSkipped = { skipped?: WslMoveNoticeSkipped[]; skippedMore?: number }

const refusalDetail = (preview: WslMovePreview | WslMoveResult): { detail?: string } =>
  'detail' in preview && preview.detail ? { detail: preview.detail } : {}

const waitsForUnsavedText = (preview: WslMovePreview | WslMoveResult): boolean =>
  'detail' in preview &&
  (preview.detail === WSL_MOVE_TEXT_NOT_KEPT_DETAIL ||
    preview.detail === WSL_MOVE_EARLIER_MOVE_WAITS_DETAIL)

/** Not for a terminal whose folder is unknown: it may be open elsewhere. */
function openTerminalsOf(result: WslMovePreview | WslMoveResult): {
  openTerminals?: WslMoveOpenTerminals
  openTerminalsMore?: number
} {
  const names =
    'terminalNames' in result &&
    (result.pauseReason === 'terminals_live' ||
      result.missingWorkspaceReason === 'terminal_running')
      ? (result.terminalNames ?? [])
      : []
  const more = names.length - WSL_MOVE_OPEN_TERMINALS_MAX
  return names.length > 0
    ? {
        openTerminals: names
          .slice(0, WSL_MOVE_OPEN_TERMINALS_MAX)
          .map((name) => sliceAtCodeUnitLimit(name, WSL_MOVE_OPEN_TERMINAL_NAME_MAX)),
        ...(more > 0 ? { openTerminalsMore: more } : {})
      }
    : {}
}

function refusalOutcome(
  code: WslMoveRefusalCode,
  preview: WslMovePreview | WslMoveResult
): WslMoveOutcome {
  switch (code) {
    case 'wsl_move_nothing_new':
      // What it left, so Orca's own move can tell the user once why nothing moves.
      return {
        next: 'idle',
        settled: true,
        ...skippedOf('refused' in preview ? preview.refused : undefined)
      }
    case 'wsl_move_unavailable':
      return { next: 'idle' }
    // Retried on the next trigger; an undo that releases parks the distro as declined.
    case 'wsl_move_already_running':
    case 'wsl_move_undo_running':
      return { next: 'stay' }
    case 'wsl_move_terminals_blocked':
      return {
        next: 'deferred',
        blockers: 'blockers' in preview ? (preview.blockers ?? []) : []
      }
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
      return {
        next: 'transient',
        reason: code,
        ...refusalDetail(preview),
        ...('hostFailure' in preview && wslHostNotAtFault(preview.hostFailure)
          ? { excused: true as const }
          : {}),
        // Truncated: a connect error can carry a long remote detail, cut between code points.
        ...('message' in preview && preview.message
          ? { error: sliceAtCodeUnitLimit(preview.message, 2_000) }
          : {})
      }
    case 'wsl_move_scope_changed':
      return {
        next: 'transient',
        reason: code,
        undone: true,
        ...refusalDetail(preview),
        ...(waitsForUnsavedText(preview) ? { excused: true as const } : {})
      }
    case 'wsl_move_distro_replaced':
      return { next: 'distro-replaced' }
    case 'wsl_move_distro_unverified':
      return { next: 'transient', reason: code }
    case 'wsl_move_pause_failed':
      return refusalDetail(preview).detail === WSL_MOVE_THREW_AFTER_PAUSE
        ? { next: 'transient', reason: code }
        : {
            next: 'transient',
            reason: code,
            undone: true,
            // Kept only where it decides the next try; other details can hold names.
            ...(wslMoveOnlyChanged({ reason: code, ...refusalDetail(preview) })
              ? refusalDetail(preview)
              : {}),
            ...openTerminalsOf(preview)
          }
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

function skippedOf(refused: readonly WslMoveRefusedProject[] | undefined): WslMoveOutcomeSkipped {
  const skipped = (refused ?? []).flatMap(({ kind, id, reason }): WslMoveNoticeSkipped[] => {
    const told = WSL_MOVE_NOTICE_SKIPPED_REASONS.find((known) => known === reason)
    return told ? [{ id, ...(kind === 'repo' ? {} : { kind: 'folder' }), reason: told }] : []
  })
  if (skipped.length === 0) {
    return {}
  }
  const more = skipped.length - WSL_MOVE_NOTICE_SKIPPED_MAX
  return {
    skipped: skipped.slice(0, WSL_MOVE_NOTICE_SKIPPED_MAX),
    ...(more > 0 ? { skippedMore: more } : {})
  }
}

/** Only Wait is offered for a terminal that is still starting. */
export const lastingWslMoveBlockers = (blockers: readonly WslMoveBlocker[]): WslMoveBlocker[] =>
  blockers.filter(({ actions }) => actions.some((action) => action !== 'wait'))

/** How far it got; `leaves`: a project is still here that a move could take. */
export function wslMoveThrough(
  result: WslMovePreview | WslMoveResult,
  leaves: boolean
): WslMoveThrough {
  if (result.outcome === 'moved') {
    return leaves ? 'part' : 'move'
  }
  if (leaves) {
    return 'answer'
  }
  // With nothing new there is nothing left that a move could take.
  const isNothingNew = result.outcome === 'refused' && result.code === 'wsl_move_nothing_new'
  return isNothingNew ? 'move' : wslMoveCheckThrough(result)
}

/**
 * Whether a check got through. Not if a terminal that is still starting is all that is in the way: it
 * may never get there, and holds nothing itself.
 */
export function wslMoveCheckThrough(preview: WslMovePreview | WslMoveResult): 'answer' | 'check' {
  if (preview.outcome !== 'ready') {
    return 'answer'
  }
  const { blockers } = preview
  return blockers.length === 0 || lastingWslMoveBlockers(blockers).length > 0 ? 'check' : 'answer'
}

export function classifyWslMoveOutcome(result: WslMovePreview | WslMoveResult): WslMoveOutcome {
  switch (result.outcome) {
    case 'ready':
      return result.blockers.length > 0
        ? {
            next: 'deferred',
            blockers: result.blockers
          }
        : { next: 'start' }
    case 'refused':
      return refusalOutcome(result.code, result)
    case 'moved':
      return {
        next: 'done',
        migrationId: result.migrationId,
        ...(result.later?.length ? { later: result.later.length } : {}),
        ...skippedOf(result.refused)
      }
    case 'reset':
      return pathConflictOutcome(result.detail) ?? { next: 'transient', reason: result.detail }
    case 'waiting-for-host':
      return {
        next: 'waiting',
        migrationId: result.migrationId,
        ...(result.later?.length ? { later: result.later.length } : {}),
        ...skippedOf(result.refused)
      }
  }
}
