import { PaneOwnerContentionError } from '../../ipc/pty/pane/pane-spawn-operation'
import type { WindowLayoutCommand } from '../terminal/layout/runtime-layout-apply'
import type { RestoredPaneTrigger, StartedPty } from '../terminal/recovery/restored-pane-start'
import type { RestoredPanesDeps } from './restored-panes-contract'

/** Main's start of a pane its layout command wrote. A restart whose start resumed nothing there
 *  (the pane is gone, or it failed before its terminal started) reports the worker its stop held
 *  at once, not after the in-place wait. */
export function startPaneForLayoutCommand(
  { restarts, recovery }: Pick<RestoredPanesDeps, 'restarts' | 'recovery'>,
  command: WindowLayoutCommand,
  start: (trigger: RestoredPaneTrigger) => Promise<StartedPty | null>
): Promise<StartedPty | null> {
  if (command.type !== 'restartPane') {
    return start({ byLayoutCommand: true })
  }
  const { paneKey, launchAgent } = command
  const stopped = restarts().replacedPaneStopOf(command)
  const resumedNothing = (): void =>
    recovery().terminalWorkerRestartResume.releaseReplacedPane(paneKey, null)
  return start({
    byLayoutCommand: true,
    trackAsWindowStart: true,
    ...(stopped?.replacesCodexPtyId ? { replacesPtyId: stopped.replacesCodexPtyId } : {}),
    ...(stopped?.preKillResume ? { preKillResume: stopped.preKillResume } : {}),
    ...(launchAgent ? { fallbackLaunchAgent: launchAgent } : {})
  }).then(
    (pty) => {
      if (!pty) {
        resumedNothing()
      }
      return pty
    },
    (error: unknown) => {
      // Contention: another terminal runs in the pane, maybe the worker's own resumed agent.
      if (!(error instanceof PaneOwnerContentionError)) {
        resumedNothing()
      }
      throw error
    }
  )
}
