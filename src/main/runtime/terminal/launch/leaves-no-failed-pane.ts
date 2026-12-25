import { isClosedPaneRefusal } from '../../../../shared/workspace-layout/closed-pane-spawn-refusal'
import { PaneOwnerContentionError } from '../../../ipc/pty/pane/pane-spawn-operation'
import { isHostShuttingDown } from '../../../startup/quit/host-shutdown-state'

/** Whether a start's failure keeps no pane to show it in. */
export function leavesNoFailedPane(error: unknown): boolean {
  return (
    // Contention: another owner's terminal runs in the pane and the window attaches to it.
    error instanceof PaneOwnerContentionError ||
    // Closed meanwhile: keeping it would bring the pane back.
    (error instanceof Error && isClosedPaneRefusal(error.message)) ||
    // Quit: the start was cut short, not failed, and the failure shown is memory only; a tab its
    // start wrote first restores unstarted and starts on view.
    isHostShuttingDown()
  )
}
