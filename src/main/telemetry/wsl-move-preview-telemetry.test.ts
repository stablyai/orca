import { expect, it, vi } from 'vitest'
import { RemoteRuntimeClientError } from '../../shared/remote-runtime/remote-runtime-client-error'
import { eventSchemas } from '../../shared/telemetry/telemetry-event-registry'

const track = vi.hoisted(() => vi.fn())
vi.mock('./client', () => ({ track }))

import { runTrackedWslMovePreview } from './wsl-move-preview-telemetry'
import { WslMoveKeyCollisionError } from '../persistence/moving-wsl-projects/manifest-scope/wsl-move-canonical-form'
import { WslMoveJournalUnreadableError } from '../persistence/moving-wsl-projects/cutover-recovery/wsl-move-cutover-journal'
import { wslMoveErrorCode } from '../../shared/wsl-move/wsl-move-error-code'
import { wslMoveResetReason } from './wsl-move-reset-reason'

it('reports a failing preview once until its reason changes or it answers', async () => {
  const preview = (error?: Error): Promise<unknown> =>
    runTrackedWslMovePreview('Ubuntu', 'auto', async () => {
      if (error) {
        throw error
      }
      return { outcome: 'refused', code: 'wsl_move_nothing_new' }
    }).catch(() => undefined)
  // Paths that hold another reason's code: only the error's class may name it.
  const collision = new WslMoveKeyCollisionError(
    '/home/me/orcad_migration_blob_failed',
    '/home/me/wsl_move_ledger_changed'
  )
  const noWindow = new Error('wsl_move_window_unavailable')
  for (const error of [collision, collision, noWindow, undefined, noWindow]) {
    await preview(error)
  }
  const rows = track.mock.calls.map(([, props]) => props)
  expect(rows.map((row) => [row.outcome, row.reset_reason, row.initiator])).toEqual([
    ['preview_failed', 'key_collision', 'auto'],
    ['preview_failed', 'window_unavailable', 'auto'],
    ['preview_failed', 'window_unavailable', 'auto']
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
  [new Error('orcad_migration_dormant_source_key_invalid'), 'saved_state_invalid'],
  [new WslMoveJournalUnreadableError('/home/me/orcad_migration_blob_failed'), 'journal_failed'],
  [new Error('orcad_migration_dormant_id_conflict:worktree_meta:x'), 'host_rejected'],
  [
    new Error('orcad_migration_commit_failed:orcad_migration_destination_unsupported'),
    'host_rejected'
  ],
  [new Error('wsl_move_ledger_changed'), 'journal_failed'],
  [new Error('pause:sleep-failed'), 'pause_failed'],
  [new Error('pause:exit-unverifiable'), 'exit_unverifiable'],
  [Object.assign(new Error('busy'), { code: 'EBUSY' }), 'local_read_failed'],
  [new Error('something new'), 'other']
])('names %s as %s', (error, reason) => {
  expect(wslMoveResetReason(error.message, wslMoveErrorCode(error))).toBe(reason)
})
