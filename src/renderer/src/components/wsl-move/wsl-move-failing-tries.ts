/** A move that keeps failing before it finishes: when that is worth telling, and why it failed. */
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { ORCAD_MIGRATION_SOURCE_NOT_THIS_HOST } from '../../../../shared/orcad-migration/orcad-migration-source-kind'
import type {
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorState
} from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { wslFailureWithoutCommand } from './wsl-failure-reason'
import { wslMoveRefusalMessage } from './wsl-move-copy'
import { wslMoveResetReason } from './wsl-move-host-copy'

type Backoff = Extract<WslMoveOrchestratorState, { kind: 'backoff' }>

/** Either count spans at least half an hour of tries, so one hiccup says nothing. */
export function isWslMoveFailingRepeatedly({
  state,
  attempts
}: WslMoveOrchestratorRecord): boolean {
  return (
    state.kind === 'backoff' &&
    state.waits === undefined &&
    (attempts >= 2 || (state.retries ?? 0) >= 3)
  )
}

export function wslMoveFailureReason(
  { reason, error }: Backoff,
  distro: string,
  t: Translate = translate
): string | null {
  if (error) {
    return wslFailureWithoutCommand(error)
  }
  switch (reason) {
    case 'wsl_move_host_unavailable':
    case 'wsl_move_host_update_required':
    case 'wsl_move_pause_failed':
    case 'wsl_move_scope_changed':
    case 'wsl_move_finished_earlier_move':
      return wslMoveRefusalMessage({ outcome: 'refused', code: reason }, distro, 'result', t)
    case 'wsl_move_host_not_wsl_launched':
      return wslMoveResetReason(ORCAD_MIGRATION_SOURCE_NOT_THIS_HOST, distro, t)
  }
  return reason && !reason.startsWith('wsl_move_') ? wslMoveResetReason(reason, distro, t) : null
}
