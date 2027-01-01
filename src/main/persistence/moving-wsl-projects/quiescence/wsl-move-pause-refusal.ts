import type { WslMoveRefusal } from '#shared/wsl-move/wsl-move-driver-types'
import type { WslMovePauseReason } from '#shared/wsl-move/wsl-move-pause-reason'
import { splitWorktreeId } from '#shared/worktree/id'
import type { WslMoveQuiesceResult } from './wsl-move-quiesce'

/** The refusal names what stayed awake, since the console is not visible in a packaged build. */
export function wslMovePauseFailedReasons(failedWorktreeIds: readonly string[]): string[] {
  return failedWorktreeIds.map(
    (worktreeId) =>
      `Orca could not pause ${splitWorktreeId(worktreeId)?.worktreePath ?? worktreeId}.`
  )
}

/** A pause that threw: the window's side of it, or nothing a fixed code names. */
export function wslMovePauseErrorReason(message: string): WslMovePauseReason {
  return /^(?:renderer_unavailable|worktree_sleep_timeout|project_move_pause_)/u.test(message)
    ? 'window'
    : 'other'
}

/** The window whose part of the pause failed, unless it is the main one. */
export function wslMovePauseErrorWindow(error: unknown): string | undefined {
  return error instanceof Error && 'windowTitle' in error && typeof error.windowTitle === 'string'
    ? error.windowTitle
    : undefined
}

function quiescePauseReason(
  quiesced: Extract<WslMoveQuiesceResult, { outcome: 'refused' }>
): WslMovePauseReason {
  switch (quiesced.reason) {
    case 'terminals-changed':
      return 'terminals_changed'
    case 'terminals-live':
      return 'terminals_live'
    case 'exit-unverifiable':
      return quiesced.pauseReason ?? 'exit_unverifiable'
    case 'renderer-unavailable':
    case 'sleep-timed-out':
    case 'sleep-failed':
      return quiesced.pauseReason ?? wslMovePauseErrorReason(quiesced.detail ?? '')
    case 'terminals-blocked':
    case 'quiesce-in-progress':
    case 'fence-failed':
    case 'journal-failed':
    case 'quiesce-failed':
      return 'other'
  }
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
    pauseReason: quiescePauseReason(quiesced),
    ...(quiesced.liveTerminal ? { liveTerminal: quiesced.liveTerminal } : {}),
    ...(quiesced.terminalStopCause ? { terminalStopCause: quiesced.terminalStopCause } : {}),
    ...(quiesced.missingWorkspaceReason
      ? { missingWorkspaceReason: quiesced.missingWorkspaceReason }
      : {}),
    ...(quiesced.otherDaemon ? { otherDaemon: quiesced.otherDaemon } : {}),
    ...(quiesced.terminalNames?.length ? { terminalNames: quiesced.terminalNames } : {}),
    ...(quiesced.windowTitle ? { windowTitle: quiesced.windowTitle } : {}),
    ...(quiesced.failedWorktreeIds?.length
      ? { reasons: wslMovePauseFailedReasons(quiesced.failedWorktreeIds) }
      : {})
  }
}
