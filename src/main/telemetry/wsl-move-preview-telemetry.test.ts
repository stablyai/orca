import { expect, it, vi } from 'vitest'
import { RemoteRuntimeClientError } from '../../shared/remote-runtime/remote-runtime-client-error'
import { eventSchemas } from '../../shared/telemetry/telemetry-event-registry'

const track = vi.hoisted(() => vi.fn())
vi.mock('./client', () => ({ track }))

import { runTrackedWslMovePreview } from './wsl-move-preview-telemetry'
import { WslMoveKeyCollisionError } from '../persistence/moving-wsl-projects/manifest-scope/wsl-move-canonical-form'
import { WslMoveJournalUnreadableError } from '../persistence/moving-wsl-projects/cutover-recovery/wsl-move-cutover-journal'
import { parseRetiredNames } from '../../shared/orcad-migration/orcad-migration-dormant-state-entry-validation'
import { wslMoveErrorCode } from '../../shared/wsl-move/wsl-move-error-code'
import { wslMoveResetReason } from './wsl-move-reset-reason'

it('reports each reason a preview fails for once, and never its text', async () => {
  const errors = [
    // Paths that hold another reason's code: only the error's class may name it.
    new WslMoveKeyCollisionError(
      '/home/me/orcad_migration_blob_failed',
      '/home/me/wsl_move_ledger_changed'
    ),
    new Error('orcad_migration_dormant_id_conflict:worktree_meta:/home/me/app'),
    new Error('could not read /home/me/app')
  ]
  for (const error of [...errors, ...errors]) {
    const failing = runTrackedWslMovePreview('Ubuntu', 'auto', () => Promise.reject(error))
    await expect(failing).rejects.toBe(error)
  }
  const rows = track.mock.calls.map(([, props]) => props)
  expect(rows.map((row) => [row.outcome, row.reset_reason, row.initiator])).toEqual([
    ['preview_failed', 'key_collision', 'auto'],
    ['preview_failed', 'host_rejected', 'auto'],
    ['preview_failed', 'other', 'auto']
  ])
  expect(JSON.stringify(rows)).not.toMatch(/home|Ubuntu/)
  expect(rows.every((row) => eventSchemas.wsl_move.safeParse(row).success)).toBe(true)
})

it.each([
  [new RemoteRuntimeClientError('remote_runtime_unavailable', 'reworded'), 'host_call_dropped'],
  [new Error('orcad_migration_path_rewrite_key_collision'), 'path_collision'],
  [new Error('orcad_migration_source_blob_changed:shell-history'), 'source_changed'],
  [new Error('orcad_migration_dormant_automation_rrule_invalid'), 'saved_automation_invalid'],
  [new Error('orcad_migration_dormant_automation_run_id_invalid'), 'saved_automation_runs_invalid'],
  [new Error('orcad_migration_dormant_workspace_session_pty_invalid'), 'saved_session_invalid'],
  [new Error('orcad_migration_dormant_worktree_lineage_invalid'), 'saved_lineage_invalid'],
  [new Error('orcad_migration_dormant_worktree_meta_comment_invalid'), 'saved_workspace_invalid'],
  [new Error('orcad_migration_terminal_history_not_json'), 'saved_history_invalid'],
  [new Error('orcad_migration_dormant_ui_routing_scope_invalid'), 'saved_window_state_invalid'],
  [new Error('orcad_migration_manifest_projectGroups_duplicate_id'), 'saved_project_invalid'],
  [new Error('orcad_migration_dormant_automation_runs_too_many'), 'saved_limit_exceeded'],
  [new Error('orcad_migration_shell_history_too_large:/home/me/app'), 'saved_limit_exceeded'],
  [new Error('orcad_migration_dormant_source_key_invalid'), 'saved_state_invalid'],
  [new WslMoveJournalUnreadableError('/home/me/orcad_migration_blob_failed'), 'journal_failed'],
  [new Error('orcad_migration_dormant_id_conflict:worktree_meta:x'), 'host_rejected'],
  [
    new Error('orcad_migration_commit_failed:orcad_migration_destination_unsupported'),
    'host_rejected'
  ],
  [new Error('wsl_move_ledger_changed'), 'journal_failed'],
  [new Error('wsl_move_already_in_flight'), 'move_in_flight'],
  [new Error('wsl_move_browser_sessions_not_ready'), 'local_read_failed'],
  [new Error('wsl_move_manifest_not_planned'), 'source_changed'],
  [new Error('pause:sleep-failed'), 'pause_failed'],
  [new Error('pause:exit-unverifiable'), 'exit_unverifiable'],
  [Object.assign(new Error('busy'), { code: 'EBUSY' }), 'local_read_failed'],
  [new Error('something new'), 'other']
])('names %s as %s', (error, reason) => {
  expect(wslMoveResetReason(error.message, wslMoveErrorCode(error))).toBe(reason)
})

it('names too many retired workspace names as a limit, not damaged data', () => {
  const names = Array.from({ length: 2_049 }, (_, index) => `name-${index}`)
  let message = ''
  try {
    parseRetiredNames({ repoId: 'repo-1', registry: { exhaustedTiers: 0, names } })
  } catch (error) {
    message = String(error)
  }
  expect(wslMoveResetReason(message)).toBe('saved_limit_exceeded')
})
