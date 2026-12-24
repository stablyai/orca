import { describe, expect, it } from 'vitest'
import { wslMoveQuiesceRefusal } from './wsl-move-pause-refusal'

describe('wslMoveQuiesceRefusal', () => {
  // #61856: a refused quiesce named nothing; the stuck workspace only reached the console.
  it('names the workspaces the quiesce Sleep left awake', () => {
    expect(
      wslMoveQuiesceRefusal({
        outcome: 'refused',
        reason: 'sleep-failed',
        failedWorktreeIds: ['repo-1::/home/me/src/app/.claude/worktrees/old'],
        pauseReason: 'workspace_not_found',
        fenceLifted: true
      })
    ).toEqual({
      outcome: 'refused',
      code: 'wsl_move_pause_failed',
      detail: 'sleep-failed',
      pauseReason: 'workspace_not_found',
      reasons: ['Orca could not pause /home/me/src/app/.claude/worktrees/old.']
    })
  })

  it.each([
    [{ reason: 'terminals-live' }, 'terminals_live'],
    [{ reason: 'exit-unverifiable', detail: 'x' }, 'exit_unverifiable'],
    [{ reason: 'exit-unverifiable', pauseReason: 'exit_daemon_silent' }, 'exit_daemon_silent'],
    [{ reason: 'sleep-failed', detail: 'project_move_pause_renderer_timeout' }, 'window'],
    [{ reason: 'renderer-unavailable', detail: 'renderer_unavailable' }, 'window'],
    [{ reason: 'sleep-timed-out', detail: 'worktree_sleep_timeout' }, 'window'],
    [{ reason: 'sleep-failed', detail: 'EACCES /home/me' }, 'other'],
    [{ reason: 'fence-failed' }, 'other']
  ] as const)('gives %o the code %s', (quiesced, pauseReason) => {
    expect(
      wslMoveQuiesceRefusal({ outcome: 'refused', fenceLifted: true, ...quiesced })
    ).toMatchObject({ code: 'wsl_move_pause_failed', pauseReason })
  })
})
