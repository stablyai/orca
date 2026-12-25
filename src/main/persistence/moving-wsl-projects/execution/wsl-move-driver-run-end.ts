/**
 * How a run ended, for a window that only follows its progress (it reloaded mid-move, or the move
 * started elsewhere). A committed run says so with `done`; without this, any other end left that
 * window's dialog on its last step until a reload.
 */
import type {
  WslMoveProgressStep,
  WslMoveResult
} from '../../../../shared/wsl-move/wsl-move-driver-types'
import type { WslMoveFocusBeforePause } from '../../../../shared/wsl-move/wsl-move-cutover'
import type { WslMoveDriverDeps } from './wsl-move-driver-ports'
import { isWslDistroRunningForBackgroundWork } from '../../../wsl/discovery/wsl-background-distro-gate'
import { getActiveSidebarWorkspaceId } from '../../../../shared/workspace/identity/workspace-scope'

/** The pause clears only a focus inside the move's scope; one outside it was never the move's to give back. */
export function wslMoveFocusInScope(
  focus: WslMoveFocusBeforePause,
  workspaceIds: readonly string[]
): WslMoveFocusBeforePause | null {
  const workspaceId = getActiveSidebarWorkspaceId(focus.activeWorkspaceKey, focus.activeWorktreeId)
  return workspaceId && workspaceIds.includes(workspaceId) ? focus : null
}

export async function reportWslMoveRunEnd(
  deps: WslMoveDriverDeps,
  distro: string,
  run: (tracked: WslMoveDriverDeps) => Promise<WslMoveResult>,
  /** The in-scope focus the run's pause cleared, once it paused; null before or out of scope. */
  pausedFocus: () => WslMoveFocusBeforePause | null = () => null
): Promise<WslMoveResult> {
  let lastStep: WslMoveProgressStep = 'preparing'
  const result = await run({
    ...deps,
    progress: (event) => {
      lastStep = event.step
      deps.progress(event)
    }
  })
  if (result.outcome !== 'moved') {
    // Nothing moved: the windows may take back the selection the pause cleared.
    // E9: selecting the workspace wakes its terminals, so a distro that stopped mid-move gets nothing
    // back. The running list is read without booting anything.
    const resumes =
      (result.outcome === 'refused' || result.outcome === 'reset') &&
      (await isWslDistroRunningForBackgroundWork(distro))
    const focus = resumes ? pausedFocus() : null
    deps.progress({ distro, step: lastStep, result, ...(focus ? { focusBeforePause: focus } : {}) })
    deps.resumePausedWorkspaces(resumes ? 'now' : 'user-input')
  }
  return result
}
