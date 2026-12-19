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
        fenceLifted: true
      })
    ).toEqual({
      outcome: 'refused',
      code: 'wsl_move_pause_failed',
      detail: 'sleep-failed',
      reasons: ['Quibo could not pause /home/me/src/app/.claude/worktrees/old.']
    })
  })
})
