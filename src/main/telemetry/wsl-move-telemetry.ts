/**
 * Migration-outcome telemetry for a WSL move: started, then finished, reset, refused or
 * waiting for its host, with the phase it reached, a reason code and duration and size buckets.
 * Every raw code is narrowed onto the schema's enums here; nothing a user or host named leaves.
 */
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import {
  WSL_MOVE_LEFT_OUT_REASON_VALUES,
  WSL_MOVE_REFUSAL_VALUES
} from '#shared/telemetry/schemas/telemetry-wsl-move-event-schemas'
import type {
  WslMoveBlocker,
  WslMoveProgressStep,
  WslMoveRefusal,
  WslMoveRefusedProject,
  WslMoveRefusalCode,
  WslMoveResult
} from '#shared/wsl-move/wsl-move-driver-types'
import type {
  WslMoveConnectWait,
  WslMoveDropStep,
  WslMoveHostDrop
} from '#shared/wsl-move/wsl-move-host-drop'
import { errorMessage } from '#shared/errors/error-message'
import type { WslMoveCutoverPhase, WslMoveInitiator } from '#shared/wsl-move/wsl-move-cutover'
import type { WslMoveDriverDeps } from '../persistence/moving-wsl-projects/execution/wsl-move-driver-ports'
import { track } from './client'
import { wslMoveErrorCode } from '#shared/wsl-move/wsl-move-error-code'
import {
  wslMovePathConflictsWith,
  wslMoveUnverifiableReasons
} from '#shared/wsl-move/wsl-move-unverifiable-reason'
import { wslMoveHostDropDetails } from '../persistence/moving-wsl-projects/execution/wsl-move-host-drop'
import { wslMoveResetDetail } from './wsl-move-reset-detail'
import { wslMoveResetReason } from './wsl-move-reset-reason'
import { observeWslMoveSleeps } from './wsl-move-sleep-telemetry'

type Props = EventProps<'wsl_move'>

// Why: a new refusal code must get its own telemetry value, not fall into `other` unnoticed.
type RefusalSuffix = WslMoveRefusalCode extends `wsl_move_${infer Suffix}` ? Suffix : never
type UnlistedRefusal = Exclude<RefusalSuffix, (typeof WSL_MOVE_REFUSAL_VALUES)[number]>
const everyRefusalListed: [UnlistedRefusal] extends [never] ? true : never = true
void everyRefusalListed

function pick<T extends string>(values: readonly T[], value: string, fallback: T): T {
  return values.find((candidate) => candidate === value) ?? fallback
}

export function durationBucket(durationMs: number): Props['duration_bucket'] {
  if (durationMs < 5_000) {
    return 'lt_5s'
  }
  if (durationMs < 15_000) {
    return '5s_15s'
  }
  return durationMs < 60_000 ? '15s_60s' : 'gte_60s'
}

function bytesBucket(bytes: number): Props['bytes_bucket'] {
  const mb = 1024 * 1024
  if (bytes <= 0) {
    return '0'
  }
  if (bytes < mb) {
    return 'lt_1mb'
  }
  if (bytes < 10 * mb) {
    return '1mb_10mb'
  }
  return bytes < 100 * mb ? '10mb_100mb' : 'gte_100mb'
}

function phaseValue(phase: WslMoveCutoverPhase | null): Props['phase'] {
  switch (phase) {
    case null:
      return 'none'
    case 'destination-staged':
      return 'destination_staged'
    case 'blobs-transferred':
      return 'blobs_transferred'
    case 'destination-committed':
    case 'client-rewritten':
    case 'retained':
      return 'destination_committed'
    case 'prepared':
    case 'source-fenced':
    case 'quiesced':
      return 'before_stage'
  }
}

/** Why a `pause_failed` move could not pause; nothing for any other refusal. */
export function wslMovePauseReasonProps(
  refusal: WslMoveRefusal
): Pick<Props, 'pause_reason' | 'missing_workspace_reason'> {
  return refusal.code === 'wsl_move_pause_failed'
    ? {
        pause_reason: refusal.pauseReason ?? 'other',
        ...(refusal.missingWorkspaceReason
          ? { missing_workspace_reason: refusal.missingWorkspaceReason }
          : {})
      }
    : {}
}

/** Which terminal was still open after the pause; nothing for any other reason. */
function wslMoveLiveTerminalProps(refusal: WslMoveRefusal): Pick<Props, 'live_terminal'> {
  return refusal.code === 'wsl_move_pause_failed' &&
    refusal.pauseReason === 'terminals_live' &&
    refusal.liveTerminal
    ? { live_terminal: refusal.liveTerminal }
    : {}
}

/** Why a workspace stayed awake; nothing for any other reason. */
function wslMoveTerminalStopProps(refusal: WslMoveRefusal): Pick<Props, 'terminal_stop_cause'> {
  return refusal.code === 'wsl_move_pause_failed' &&
    refusal.pauseReason === 'terminal_stop' &&
    refusal.terminalStopCause
    ? { terminal_stop_cause: refusal.terminalStopCause }
    : {}
}

/** Why a `host_unavailable` host could not be set up or reached; nothing for any other refusal. */
export function wslMoveHostFailureProps(refusal: WslMoveRefusal): Pick<Props, 'host_failure'> {
  return refusal.code === 'wsl_move_host_unavailable'
    ? { host_failure: refusal.hostFailure ?? 'other' }
    : {}
}

/** What fills a `manifest_too_large` move; nothing for any other refusal. */
export function wslMoveLargestPartProps(
  refusal: WslMoveRefusal
): Pick<Props, 'manifest_largest_part'> {
  return refusal.code === 'wsl_move_manifest_too_large' && refusal.largestPart
    ? { manifest_largest_part: refusal.largestPart }
    : {}
}

/** What stopped a `scope_changed` move after its pause; nothing for any other refusal. */
export function wslMoveChangedPartProps(refusal: WslMoveRefusal): Pick<Props, 'changed_part'> {
  return refusal.code === 'wsl_move_scope_changed' && refusal.changedPart
    ? { changed_part: refusal.changedPart }
    : {}
}

/** Which saved state an `export_incomplete` move could not take; nothing for any other refusal. */
export function wslMoveExportReasonProps(refusal: WslMoveRefusal): Pick<Props, 'export_reason'> {
  return refusal.code === 'wsl_move_export_incomplete'
    ? { export_reason: refusal.exportReason ?? 'other' }
    : {}
}

/** Why Orca could not prepare a move, from the refusal's code; `none` when it carries none. */
export function wslMoveRefusalReason(refusal: WslMoveRefusal): Props['reset_reason'] {
  return refusal.errorCode ? wslMoveResetReason(refusal.errorCode, refusal.errorCode) : 'none'
}

/** A left-out project otherwise shows only as a finished move, or as `nothing_new`. */
export function wslMoveLeftOutReasonProps(
  refused: readonly WslMoveRefusedProject[] | undefined,
  isPart = false
): Pick<Props, 'left_out_reasons'> {
  const codes = new Set(refused?.map(({ reason }) => reason.replaceAll('-', '_')))
  if (isPart) {
    codes.add('next_move')
  }
  const reasons = WSL_MOVE_LEFT_OUT_REASON_VALUES.filter((value) => codes.has(value))
  return reasons.length > 0 ? { left_out_reasons: reasons } : {}
}

export function wslMoveUnverifiableReasonProps(
  blockers: readonly WslMoveBlocker[] | undefined
): Pick<Props, 'unverifiable_reasons'> {
  const reasons = wslMoveUnverifiableReasons(blockers)
  return reasons.length > 0 ? { unverifiable_reasons: reasons } : {}
}

export function wslMovePathConflictProps(
  refused: readonly WslMoveRefusedProject[] | undefined
): Pick<Props, 'path_conflict_with'> {
  const owners = wslMovePathConflictsWith(refused)
  return owners.length > 0 ? { path_conflict_with: owners } : {}
}

const DROP_STEP: Record<WslMoveProgressStep, WslMoveDropStep> = {
  preparing: 'preparing',
  'pausing-terminals': 'pausing',
  copying: 'copying',
  switching: 'switching',
  finishing: 'finishing',
  done: 'finishing'
}

/** Why and where the host dropped a call; nothing for any other failure. */
export function wslMoveHostDropProps(
  reason: Props['reset_reason'],
  { hostDrop, connectWait }: { hostDrop?: WslMoveHostDrop; connectWait?: WslMoveConnectWait },
  step: WslMoveDropStep
): Pick<Props, 'host_drop' | 'drop_step' | 'connect_wait'> {
  return reason === 'host_call_dropped'
    ? {
        host_drop: hostDrop ?? 'other',
        drop_step: step,
        ...(connectWait ? { connect_wait: connectWait } : {})
      }
    : {}
}

export function wslMoveOutcomeProps(
  result: WslMoveResult,
  observed: { phase: WslMoveCutoverPhase | null; bytesTotal: number; durationMs: number }
): Props {
  const base = {
    duration_bucket: durationBucket(observed.durationMs),
    bytes_bucket: bytesBucket(observed.bytesTotal)
  }
  switch (result.outcome) {
    case 'moved':
      return {
        outcome: 'finished',
        refusal: 'none',
        phase: phaseValue(result.phase),
        reset_reason: 'none',
        ...wslMovePathConflictProps(result.refused),
        ...wslMoveLeftOutReasonProps(result.refused, Boolean(result.later?.length)),
        ...base
      }
    case 'refused':
      return {
        outcome: 'refused',
        refusal: pick(WSL_MOVE_REFUSAL_VALUES, result.code.replace(/^wsl_move_/u, ''), 'other'),
        phase: phaseValue(observed.phase),
        // A pause refusal after a reset carries the reason in its detail.
        reset_reason: result.detail
          ? wslMoveResetReason(result.detail)
          : wslMoveRefusalReason(result),
        ...wslMovePauseReasonProps(result),
        ...wslMoveLiveTerminalProps(result),
        ...wslMoveTerminalStopProps(result),
        ...wslMoveHostFailureProps(result),
        ...wslMoveLargestPartProps(result),
        ...wslMoveChangedPartProps(result),
        ...wslMoveExportReasonProps(result),
        ...wslMoveUnverifiableReasonProps(result.blockers),
        ...wslMovePathConflictProps(result.refused),
        ...wslMoveLeftOutReasonProps(result.refused),
        ...base
      }
    case 'reset':
    case 'waiting-for-host': {
      const reason = wslMoveResetReason(result.detail, result.errorCode)
      return {
        outcome: result.outcome === 'reset' ? 'reset' : 'waiting_for_host',
        refusal: 'none',
        phase: phaseValue(observed.phase),
        reset_reason: reason,
        ...(reason === 'other' ? { reset_detail: wslMoveResetDetail(result) } : {}),
        ...(result.outcome === 'waiting-for-host'
          ? {
              ...wslMovePathConflictProps(result.refused),
              ...wslMoveLeftOutReasonProps(result.refused)
            }
          : {}),
        ...base
      }
    }
  }
}

export function trackWslMove(props: Props): void {
  try {
    // track() applies the consent gate and validates against the strict schema.
    track('wsl_move', props)
  } catch {
    // Telemetry never costs a move.
  }
}

/**
 * Runs one move with its start and outcome reported; the move's own result is returned as is.
 * The initiator rides on every row and in the move's journal, for its later undo and host health.
 */
export async function runTrackedWslMove(
  deps: WslMoveDriverDeps,
  initiator: WslMoveInitiator,
  run: (deps: WslMoveDriverDeps) => Promise<WslMoveResult>
): Promise<WslMoveResult> {
  const startedAt = deps.now().getTime()
  const observed: {
    phase: WslMoveCutoverPhase | null
    bytesTotal: number
    step: WslMoveProgressStep
    distro: string
  } = { phase: null, bytesTotal: 0, step: 'preparing', distro: '' }
  const sleeps = observeWslMoveSleeps(deps.quiesce)
  const tracked: WslMoveDriverDeps = {
    ...deps,
    initiator,
    quiesce: sleeps.quiesce,
    progress: (event) => {
      observed.phase = event.phase ?? observed.phase
      observed.step = event.step
      observed.distro = event.distro
      observed.bytesTotal = event.bytesTotal ?? observed.bytesTotal
      // The window keeps Orca's own move out of the move dialog.
      deps.progress({ ...event, initiator })
    }
  }
  trackWslMove({
    outcome: 'started',
    refusal: 'none',
    phase: 'none',
    reset_reason: 'none',
    duration_bucket: 'lt_5s',
    bytes_bucket: '0',
    initiator
  })
  let result: WslMoveResult
  try {
    result = await run(tracked)
  } catch (error) {
    const reason = wslMoveResetReason(errorMessage(error), wslMoveErrorCode(error))
    trackWslMove({
      outcome: 'reset',
      refusal: 'none',
      phase: phaseValue(observed.phase),
      reset_reason: reason,
      ...wslMoveHostDropProps(
        reason,
        wslMoveHostDropDetails(observed.distro, error),
        DROP_STEP[observed.step]
      ),
      duration_bucket: durationBucket(Math.max(0, deps.now().getTime() - startedAt)),
      bytes_bucket: bytesBucket(observed.bytesTotal),
      ...sleeps.props(),
      initiator
    })
    throw error
  }
  const props = wslMoveOutcomeProps(result, {
    ...observed,
    durationMs: Math.max(0, deps.now().getTime() - startedAt)
  })
  trackWslMove({
    ...props,
    ...wslMoveHostDropProps(
      props.reset_reason,
      'hostDrop' in result ? result : {},
      DROP_STEP[observed.step]
    ),
    ...sleeps.props(),
    initiator
  })
  return result
}
