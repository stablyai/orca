/**
 * The move orchestrator's telemetry: one enum-only row each time a distro's state changes,
 * so the rollout can see how many moves wait on busy terminals, back off or park, and why.
 */
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import { WSL_MOVE_REFUSAL_VALUES } from '#shared/telemetry/schemas/telemetry-wsl-move-event-schemas'
import type { WslMovePreview, WslMoveResult } from '#shared/wsl-move/wsl-move-driver-types'
import type {
  WslMoveOrchestratorParkReason,
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorTrigger
} from '#shared/wsl-move/wsl-move-orchestrator-types'
import { track } from './client'
import type { WslMoveOrchestratorEvent } from '../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-ports'
import { wslMoveResetReason } from './wsl-move-reset-reason'
import {
  wslMoveHostFailureProps,
  wslMoveExportReasonProps,
  wslMoveChangedPartProps,
  wslMoveLargestPartProps,
  wslMoveLeftOutReasonProps,
  wslMovePathConflictProps,
  wslMovePauseReasonProps,
  wslMoveRefusalReason,
  wslMoveUnverifiableReasonProps
} from './wsl-move-telemetry'

type Props = EventProps<'wsl_move_orchestrator'>

function transition(record: WslMoveOrchestratorRecord): Props['transition'] {
  switch (record.state.kind) {
    case 'moving':
      return 'started'
    case 'waiting-for-host':
      return 'waiting_for_host'
    case 'distro-gone':
      return 'distro_gone'
    case 'distro-replaced':
      return 'distro_replaced'
    case 'idle':
    case 'pending':
    case 'deferred':
    case 'backoff':
    case 'parked':
    case 'done':
      return record.state.kind
  }
}

function parkReason(reason: WslMoveOrchestratorParkReason): Props['park_reason'] {
  switch (reason) {
    case 'export-incomplete':
      return 'export_incomplete'
    case 'manifest-too-large':
      return 'manifest_too_large'
    case 'host-update-required':
      return 'host_update_required'
    case 'attempts-exhausted':
      return 'attempts_exhausted'
    case 'not-now':
      return 'not_now'
    case 'declined':
      return 'declined'
    case 'removal-pending':
      return 'removal_pending'
    case 'stuck':
      return 'stuck'
    case 'finish-pending':
      return 'finish_pending'
    case 'path-conflict':
      return 'path_conflict'
  }
}

const PRESENCE: Record<
  Extract<WslMoveOrchestratorEvent, { kind: 'away-wait' }>['presence'],
  NonNullable<Props['presence']>
> = {
  active: 'active',
  'idle-unreadable': 'idle_unreadable',
  resumed: 'resumed',
  'relayed-phone': 'relayed_phone',
  'relayed-phone-unreadable': 'relayed_phone_unreadable'
}

const EVENT_TRANSITION: Record<WslMoveOrchestratorEvent['kind'], Props['transition']> = {
  'away-wait': 'away_wait',
  'notice-shown': 'notice_shown',
  'notice-seen': 'notice_seen',
  'host-unverified': 'host_unverified',
  'distro-stopped': 'distro_stopped',
  'host-kept-disconnected': 'host_kept_disconnected',
  'host-failed': 'host_failed',
  'backoff-over-a-day': 'backoff_over_24h',
  'still-parked': 'still_parked'
}

function attemptBucket(attempts: number): Props['attempt_bucket'] {
  if (attempts <= 0) {
    return '0'
  }
  if (attempts === 1) {
    return '1'
  }
  return attempts <= 3 ? '2_3' : 'gte_4'
}

export function wslMoveOrchestratorEventProps(
  trigger: WslMoveOrchestratorTrigger,
  record: WslMoveOrchestratorRecord,
  cause?: WslMovePreview | WslMoveResult,
  event?: WslMoveOrchestratorEvent
): Props {
  const refusal =
    cause?.outcome === 'refused'
      ? (WSL_MOVE_REFUSAL_VALUES.find((value) => value === cause.code.replace(/^wsl_move_/u, '')) ??
        'other')
      : 'none'
  const resetReason =
    cause?.outcome === 'reset' || cause?.outcome === 'waiting-for-host'
      ? wslMoveResetReason(cause.detail, cause.errorCode)
      : cause?.outcome === 'refused'
        ? wslMoveRefusalReason(cause)
        : 'none'
  return {
    trigger:
      trigger === 'project-opened' || trigger === 'project-restored'
        ? 'project_opened'
        : trigger === 'launch-check'
          ? 'launch_check'
          : trigger,
    transition: event ? EVENT_TRANSITION[event.kind] : transition(record),
    ...(event?.kind === 'away-wait' ? { presence: PRESENCE[event.presence] } : {}),
    refusal,
    reset_reason: resetReason,
    ...(cause?.outcome === 'refused'
      ? {
          ...wslMovePauseReasonProps(cause),
          ...wslMoveHostFailureProps(cause),
          ...wslMoveLargestPartProps(cause),
          ...wslMoveChangedPartProps(cause),
          ...wslMoveExportReasonProps(cause)
        }
      : {}),
    ...(event?.kind === 'host-failed'
      ? {
          host_failure: event.reason,
          host_failed_again: (record.failing?.tries ?? 0) > 1,
          ...(event.step ? { host_failed_step: event.step } : {}),
          ...(event.reason === 'distro_start' && event.wslError
            ? { host_wsl_error: event.wslError }
            : {}),
          ...(event.sharedServer ? { host_shared_server: event.sharedServer } : {}),
          ...(event.hang
            ? { host_hang_where: event.hang.where, host_hang_timer: event.hang.timer }
            : {})
        }
      : {}),
    ...(cause && 'blockers' in cause ? wslMoveUnverifiableReasonProps(cause.blockers) : {}),
    ...(cause && 'refused' in cause
      ? { ...wslMovePathConflictProps(cause.refused), ...wslMoveLeftOutReasonProps(cause.refused) }
      : {}),
    ...(cause?.outcome === 'moved'
      ? wslMoveLeftOutReasonProps(cause.refused, Boolean(cause.later?.length))
      : {}),
    park_reason: record.state.kind === 'parked' ? parkReason(record.state.reason) : 'none',
    attempt_bucket: attemptBucket(record.attempts)
  }
}

export function trackWslMoveOrchestrator(props: Props): void {
  try {
    // track() applies the consent gate and validates against the strict schema.
    track('wsl_move_orchestrator', props)
  } catch {
    // Telemetry never costs a move.
  }
}
