/** A move that keeps failing before it finishes: when that is worth telling, and why it failed. */
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { ORCAD_MIGRATION_SOURCE_NOT_THIS_HOST } from '#shared/orcad-migration/orcad-migration-source-kind'
import { WSL_MOVE_EARLIER_MOVE_WAITS_DETAIL } from '#shared/wsl-move/wsl-move-driver-types'
import type {
  WslMoveOpenTerminals,
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorState
} from '#shared/wsl-move/wsl-move-orchestrator-types'
import { NAMES_SHOWN, withMore } from './wsl-move-auto-move-notice-skipped'
import { wslFailureWithoutCommand } from './wsl-failure-reason'
import { wslMoveRefusalMessage } from '../move-dialog/wsl-move-copy'
import { wslMoveResetReason } from '../move-dialog/wsl-move-host-copy'

type Backoff = Extract<WslMoveOrchestratorState, { kind: 'backoff' }>

/** Either count spans at least half an hour of tries, so one hiccup says nothing. */
export function isWslMoveFailingRepeatedly({
  state,
  attempts
}: WslMoveOrchestratorRecord): boolean {
  return (
    state.kind === 'backoff' &&
    state.waits === undefined &&
    state.reason !== 'wsl_move_finished_earlier_move' &&
    // Nothing was tried, and Orca's own wait needs no one.
    state.reason !== 'wsl_move_distro_unverified' &&
    (attempts >= 2 || (state.retries ?? 0) >= 3)
  )
}

const NAME_LENGTH_SHOWN = 60

function shortName(name: string): string {
  const chars = Array.from(name)
  return chars.length > NAME_LENGTH_SHOWN
    ? `${chars.slice(0, NAME_LENGTH_SHOWN - 1).join('')}…`
    : name
}

/** In the past: the record doesn't follow a terminal closed since. */
export function wslMoveOpenAtLastTry(
  names: WslMoveOpenTerminals,
  more: number | undefined,
  t: Translate
): string {
  return t(
    'wslMove.orchestrator.openAtLastTry',
    'At the last try, these open terminals belonged to the projects or had been in their folders: {{names}}. Finish or save your work in any still open, close them, then try again.',
    { names: withMore(names.slice(0, NAMES_SHOWN).map(shortName), names.length + (more ?? 0), t) }
  )
}

export function wslMoveFailureReason(
  { reason, error, detail, openTerminals, openTerminalsMore }: Backoff,
  distro: string,
  t: Translate = translate
): string | null {
  if (error) {
    return wslFailureWithoutCommand(error)
  }
  if (openTerminals?.length) {
    return wslMoveOpenAtLastTry(openTerminals, openTerminalsMore, t)
  }
  switch (reason) {
    // Without a detail these two can mean something else, so they give no reason.
    case 'wsl_move_host_unavailable':
      return detail === 'destination_changed'
        ? wslMoveRefusalMessage({ outcome: 'refused', code: reason, detail }, distro, 'result', t)
        : null
    case 'wsl_move_scope_changed':
      return unsavedTextReason(detail, distro, t)
    case 'wsl_move_host_update_required':
    case 'wsl_move_pause_failed':
    case 'wsl_move_distro_unverified':
      return wslMoveRefusalMessage({ outcome: 'refused', code: reason }, distro, 'result', t)
    case 'wsl_move_host_not_wsl_launched':
      return wslMoveResetReason(ORCAD_MIGRATION_SOURCE_NOT_THIS_HOST, distro, t)
  }
  return reason && !reason.startsWith('wsl_move_') ? wslMoveResetReason(reason, distro, t) : null
}

/** The move dialog names the files; the record doesn't keep them. */
function unsavedTextReason(
  detail: string | undefined,
  distro: string,
  t: Translate
): string | null {
  if (detail === WSL_MOVE_EARLIER_MOVE_WAITS_DETAIL) {
    return t(
      'wslMove.orchestrator.earlierMoveWaitsForText',
      'An earlier move to the {{distro}} host waits for unsaved changes. Save or undo your unsaved changes. If a file is not open, reopen the changes view where you edited it, such as All Changes.',
      { distro }
    )
  }
  return detail === 'unsaved-text-not-kept'
    ? t(
        'wslMove.orchestrator.unsavedTextNotKept',
        'Nothing was moved, because the move could not keep some unsaved changes. Save or undo your unsaved changes. If a file is not open, reopen the changes view where you edited it, such as All Changes.'
      )
    : null
}
