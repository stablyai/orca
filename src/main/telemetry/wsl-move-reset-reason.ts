/** Narrows why a WSL move or its preview failed onto the schema's codes; the text never leaves. */
import type { EventProps } from '../../shared/telemetry/telemetry-event-classification'
import {
  isRecoverableRemoteRuntimeConnectionError,
  toRemoteRuntimeClientErrorLike
} from '../../shared/remote-runtime/remote-runtime-client-error-classification'

type ResetReason = EventProps<'wsl_move'>['reset_reason']

// Ordered: the first match names the reason, so specific codes come before generic ones.
const RESET_REASON_PATTERNS: readonly [RegExp, ResetReason][] = [
  [/orcad_migration_staged_claim_conflict/u, 'staged_claim_conflict'],
  [/orcad_migration_repository_path_conflict/u, 'repository_path_conflict'],
  [/distro_unregistered|wsl_distro_not_registered/u, 'distro_unregistered'],
  [/terminals-started-after-pause/u, 'terminals_started'],
  [/exit-unverifiable/u, 'exit_unverifiable'],
  [/wsl_move_stage_not_staged/u, 'stage_rejected'],
  [/orcad_migration_blob/u, 'blob_rejected'],
  [/wsl_move_commit_not_committed|orcad_migration_catalog_not_staged/u, 'commit_rejected'],
  [/destination_unreachable|ECONNREFUSED|ECONNRESET|EPIPE/u, 'host_unreachable'],
  [/^pause:/u, 'pause_failed'],
  [/wsl_move_window_unavailable/u, 'window_unavailable'],
  [/orcad_migration_path_rewrite_key_collision/u, 'path_collision'],
  [/Two keys name the same thing after the move/u, 'key_collision'],
  [
    /orcad_migration_source_(blob_|snapshot_|close_intent_)?changed|shell_history_read_failed/u,
    'source_changed'
  ],
  [
    /move journal cannot be read|wsl_move_(ledger_changed|restore_hints_changed|binding_changed|record_missing|id_in_use|must_extend_its_chain|already_in_flight|in_flight|phase_|superseded|rewrite_|committed|not_committed|not_prepared|owed_abort|cutover_)/u,
    'journal_failed'
  ],
  // Codes only the host's own import raises.
  [
    /wsl_move_destination_(state|receipt)_mismatch|orcad_migration_(destination_|receipt_|snapshot_|staging_|client_state_conflict|id_reused|dormant_id_conflict|dormant_automation_run_(active|capacity|owner)|(repository|folder_workspace)_project_group_missing|project_group_parent_missing)/u,
    'host_rejected'
  ],
  // The host checks the same rows again, so `phase` tells whose check failed.
  [/orcad_migration_\w*(invalid|conflict|capacity|duplicate|too_|not_)/u, 'saved_state_invalid'],
  [
    /structured_agent_session_host_unavailable|distro_not_running|terminal_gone|renderer_unavailable|git_link_unreadable|\bE(ACCES|PERM|BUSY|IO|NOENT|MFILE|NOSPC)\b/u,
    'local_read_failed'
  ]
]

export function wslMoveResetReason(detail: string, errorCode?: string): ResetReason {
  const match = RESET_REASON_PATTERNS.find(([pattern]) => pattern.test(detail))
  if (match) {
    return match[1]
  }
  return isRecoverableRemoteRuntimeConnectionError({ code: errorCode, message: detail })
    ? 'host_call_dropped'
    : 'other'
}

export function wslMoveFailureReason(error: unknown): ResetReason {
  const { message, code } = toRemoteRuntimeClientErrorLike(error)
  return wslMoveResetReason(message, code)
}
