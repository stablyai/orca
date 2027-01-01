/**
 * The first Sleep of a move, before its snapshot is taken: nothing is fenced yet, so the gate runs
 * again right before it, and the panes it pauses are exactly the ones the gate just passed. A
 * terminal opened in between refuses the move rather than being slept without its folder.
 */
import type { WslMoveRefusal } from '#shared/wsl-move/wsl-move-driver-types'
import { errorMessage } from '#shared/errors/error-message'
import type { WslMoveDriverDeps, WslMoveTerminalScope } from './wsl-move-driver-ports'
import { refusal } from './wsl-move-driver-plan-export'
import type { WslMoveRestoreHintPane } from '../terminal-state/wsl-move-restore-hints'
import { assessWslMoveTerminals } from '../quiescence/wsl-move-terminal-gate'
import { withSleptSessionPanes } from '../terminal-state/wsl-move-slept-scrollback'
import { pauseUnlessChatsWork } from '../quiescence/wsl-move-quiesce'
import {
  wslMovePauseErrorReason,
  wslMovePauseErrorWindow,
  wslMovePauseFailedReasons
} from '../quiescence/wsl-move-pause-refusal'

const sessionsOf = (panes: readonly WslMoveRestoreHintPane[]): string =>
  JSON.stringify(panes.map((pane) => pane.sessionId).sort())

export async function pauseWslMoveScope(
  deps: Pick<
    WslMoveDriverDeps,
    'gateInputs' | 'listPanes' | 'quiesce' | 'sleptSessionPanes' | 'shellCwds'
  >,
  scope: WslMoveTerminalScope,
  /** The window's bindings of panes slept before the move, which main no longer holds. */
  reported: readonly WslMoveRestoreHintPane[] = []
): Promise<{ panes: readonly WslMoveRestoreHintPane[] } | WslMoveRefusal> {
  const before = deps.listPanes(scope)
  // Bash on the bridge reports no folder; once slept, its shell is gone and so is the folder.
  // Before the gate: a program started during this read would otherwise be slept unseen.
  const cwds = await (deps.shellCwds?.(before) ?? Promise.resolve(new Map<string, string>())).catch(
    () => new Map<string, string>()
  )
  const gate = assessWslMoveTerminals(await deps.gateInputs(scope))
  if (gate.verdict === 'blocked') {
    return refusal('wsl_move_terminals_blocked', { blockers: gate.blockers })
  }
  // Read before Sleep, since a slept pane no longer names its session; and unchanged since the gate.
  const panes = deps.listPanes(scope)
  if (sessionsOf(panes) !== sessionsOf(before)) {
    return refusal('wsl_move_pause_failed', {
      detail: 'terminals-changed',
      pauseReason: 'terminals_changed'
    })
  }
  const withCwds = panes.map((pane) => {
    const shellCwd = cwds.get(pane.sessionId)
    return shellCwd ? { ...pane, shellCwd } : pane
  })
  try {
    const { slept, blockers } = await pauseUnlessChatsWork(deps.quiesce, scope.workspaceIds, () =>
      deps.gateInputs(scope)
    )
    const { failedWorktreeIds, pauseReason, terminalStopCause } = slept
    const { missingWorkspaceReason, terminalNames } = slept
    if (blockers.length > 0) {
      return refusal('wsl_move_terminals_blocked', { blockers })
    }
    // Panes slept before the move too, so their folders reach the restore hints, not only history.
    return failedWorktreeIds.length > 0
      ? refusal('wsl_move_pause_failed', {
          detail: 'sleep-failed',
          reasons: wslMovePauseFailedReasons(failedWorktreeIds),
          ...(pauseReason ? { pauseReason } : {}),
          ...(terminalStopCause ? { terminalStopCause } : {}),
          ...(missingWorkspaceReason ? { missingWorkspaceReason } : {}),
          ...(terminalNames?.length ? { terminalNames } : {})
        })
      : {
          panes: withSleptSessionPanes(
            withCwds,
            deps.sleptSessionPanes?.(scope.workspaceIds, reported) ?? []
          )
        }
  } catch (error) {
    const detail = errorMessage(error)
    const windowTitle = wslMovePauseErrorWindow(error)
    return refusal('wsl_move_pause_failed', {
      detail,
      pauseReason: wslMovePauseErrorReason(detail),
      ...(windowTitle ? { windowTitle } : {})
    })
  }
}
