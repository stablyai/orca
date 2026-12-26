/** Narrows why a WSL move or its preview failed onto the schema's codes; the text never leaves. */
import type { EventProps } from '../../shared/telemetry/telemetry-event-classification'
import { isRecoverableRemoteRuntimeConnectionError } from '../../shared/remote-runtime/remote-runtime-client-error-classification'

type ResetReason = EventProps<'wsl_move'>['reset_reason']

const REASON_BY_ERROR_CODE: ReadonlyMap<string, ResetReason> = new Map([
  ['WslMoveKeyCollisionError', 'key_collision'],
  ['WslMoveJournalUnreadableError', 'journal_failed'],
  ...[
    'EACCES',
    'EPERM',
    'EBUSY',
    'EIO',
    'ENOENT',
    'EMFILE',
    'ENOSPC',
    'structured_agent_session_host_unavailable',
    'distro_not_running',
    'terminal_gone',
    'renderer_unavailable',
    'git_link_unreadable'
  ].map((code) => [code, 'local_read_failed'] as const)
])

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
  [/^pause:/u, 'pause_failed']
]

const OVER_LIMIT = /_(too_many|too_large|too_long|over_limit|capacity_exceeded)$/u
const CODE_IN_DETAIL = /(orcad_migration|wsl_move)_([A-Za-z0-9_]+)/gu

// By the code after its `orcad_migration_` prefix; the first prefix that fits names the reason.
const REASON_BY_MIGRATION_CODE: readonly [string, ResetReason][] = [
  ['path_rewrite_key_collision', 'path_collision'],
  ['source_blob_changed', 'source_changed'],
  ['source_snapshot_changed', 'source_changed'],
  ['source_close_intent_changed', 'source_changed'],
  ['source_changed', 'source_changed'],
  ['shell_history_read_failed', 'source_changed'],
  ['snapshot_', 'blob_rejected'],
  // Only the host's own import, or its reply, raises these.
  ['destination_', 'host_rejected'],
  ['receipt_', 'host_rejected'],
  ['staging_', 'host_rejected'],
  ['client_state_conflict', 'host_rejected'],
  ['id_reused', 'host_rejected'],
  ['dormant_id_conflict', 'host_rejected'],
  ['dormant_automation_run_active', 'host_rejected'],
  ['dormant_automation_run_capacity', 'host_rejected'],
  ['dormant_automation_run_owner_missing', 'host_rejected'],
  ['repository_project_group_missing', 'host_rejected'],
  ['folder_workspace_project_group_missing', 'host_rejected'],
  ['project_group_parent_missing', 'host_rejected'],
  // Saved data that failed a check, by what has to be repaired.
  ['dormant_automation_run', 'saved_automation_runs_invalid'],
  ['automation_run_history_', 'saved_automation_runs_invalid'],
  ['dormant_automation', 'saved_automation_invalid'],
  ['dormant_workspace_session', 'saved_session_invalid'],
  ['dormant_client_close_intent', 'saved_session_invalid'],
  ['close_intent_', 'saved_session_invalid'],
  ['dormant_lineage_', 'saved_lineage_invalid'],
  ['dormant_worktree_lineage', 'saved_lineage_invalid'],
  ['dormant_workspace_lineage', 'saved_lineage_invalid'],
  ['dormant_worktree_', 'saved_workspace_invalid'],
  ['dormant_workspace_key_', 'saved_workspace_invalid'],
  ['dormant_sparse_preset', 'saved_workspace_invalid'],
  ['dormant_retire', 'saved_workspace_invalid'],
  ['shell_history_', 'saved_history_invalid'],
  ['terminal_history_', 'saved_history_invalid'],
  ['terminal_restore_', 'saved_history_invalid'],
  ['dormant_scrollback_', 'saved_history_invalid'],
  ['dormant_ui_', 'saved_window_state_invalid'],
  ['dormant_client_state_', 'saved_window_state_invalid'],
  ['dormant_mobile_selection', 'saved_window_state_invalid'],
  ['manifest_repositor', 'saved_project_invalid'],
  ['manifest_folder_workspace', 'saved_project_invalid'],
  ['manifest_project_group', 'saved_project_invalid'],
  ['manifest_folderWorkspaces', 'saved_project_invalid'],
  ['manifest_projectGroups', 'saved_project_invalid'],
  ['dormant_', 'saved_state_invalid'],
  ['manifest_', 'saved_state_invalid']
]

const REASON_BY_MOVE_CODE: readonly [string, ResetReason][] = [
  ['window_unavailable', 'window_unavailable'],
  ['already_in_flight', 'move_in_flight'],
  ['browser_sessions_not_ready', 'local_read_failed'],
  ['manifest_not_planned', 'source_changed'],
  ['destination_state_mismatch', 'host_rejected'],
  ['destination_receipt_mismatch', 'host_rejected'],
  ...[
    'ledger_changed',
    'restore_hints_changed',
    'binding_changed',
    'record_missing',
    'id_in_use',
    'must_extend_its_chain',
    'in_flight',
    'phase_',
    'superseded',
    'rewrite_',
    'committed',
    'not_committed',
    'not_prepared',
    'owed_abort',
    'cutover_'
  ].map((prefix): [string, ResetReason] => [prefix, 'journal_failed'])
]

export function wslMoveResetReason(detail: string, errorCode?: string): ResetReason {
  const known =
    REASON_BY_ERROR_CODE.get(errorCode ?? '') ??
    REASON_BY_ERROR_CODE.get(detail) ??
    RESET_REASON_PATTERNS.find(([pattern]) => pattern.test(detail))?.[1]
  if (known) {
    return known
  }
  for (const [, family, code] of detail.matchAll(CODE_IN_DETAIL)) {
    const reasons = family === 'wsl_move' ? REASON_BY_MOVE_CODE : REASON_BY_MIGRATION_CODE
    const reason = reasons.find(([prefix]) => code.startsWith(prefix))?.[1]
    if (reason) {
      return reason.startsWith('saved_') && OVER_LIMIT.test(code) ? 'saved_limit_exceeded' : reason
    }
  }
  return isRecoverableRemoteRuntimeConnectionError({ code: errorCode, message: detail })
    ? 'host_call_dropped'
    : 'other'
}
