import type { WslMoveRefusal } from '../../../../shared/wsl-move/wsl-move-driver-types'
import { splitWorktreeId } from '../../../../shared/worktree/id'
import type { WslMoveQuiesceResult } from './wsl-move-quiesce'

/** The refusal names what stayed awake, since the console is not visible in a packaged build. */
export function wslMovePauseFailedReasons(failedWorktreeIds: readonly string[]): string[] {
  return failedWorktreeIds.map(
    (worktreeId) =>
      `Quibo could not pause ${splitWorktreeId(worktreeId)?.worktreePath ?? worktreeId}.`
  )
}

/** The driver's refusal for a quiesce that refused after lifting its fence. */
export function wslMoveQuiesceRefusal(
  quiesced: Extract<WslMoveQuiesceResult, { outcome: 'refused' }>
): WslMoveRefusal {
  if (quiesced.reason === 'terminals-blocked') {
    return {
      outcome: 'refused',
      code: 'wsl_move_terminals_blocked',
      blockers: quiesced.blockers ?? []
    }
  }
  return {
    outcome: 'refused',
    code: 'wsl_move_pause_failed',
    detail: quiesced.detail ? `${quiesced.reason}: ${quiesced.detail}` : quiesced.reason,
    ...(quiesced.failedWorktreeIds?.length
      ? { reasons: wslMovePauseFailedReasons(quiesced.failedWorktreeIds) }
      : {})
  }
}
