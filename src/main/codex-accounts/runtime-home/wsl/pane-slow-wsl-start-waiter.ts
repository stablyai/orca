import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import {
  WSL_SLOW_START_CHANNEL,
  type WslSlowStartNotice
} from '../../../../shared/terminal/pty/wsl-slow-start-notice'
import { broadcastToAllWindows } from '../../../host/full-window-broadcast-port'
import { refuseClosedPaneSpawn } from '../../../ipc/pty/ipc/closed-pane-spawn-refusal'
import { LocalPtyHostShuttingDownError } from '../../../ipc/pty/provider/local-startup-promises'
import { onPaneFenced } from '../../../persistence/terminal-topology/pane-ownership/closed-pane-binding-fence'
import type { Store } from '../../../persistence/loading-store/store'
import {
  isCallerAwaitedTab,
  onCallerAwaitedTab
} from '../../../runtime/terminal/view/caller-awaited-tabs'
import { onHostShutdown } from '../../../startup/quit/host-shutdown-state'
import type { SlowWslStartWaiter } from '../../../wsl/execution/wsl-slow-start-wait'

/** The launching pane waits out a slow WSL start, saying so, until it closes or Orca quits. */
export function slowWslStartWaiterForPane(
  store: Store,
  paneKey: string | undefined
): SlowWslStartWaiter | undefined {
  const pane = paneKey ? parsePaneKey(paneKey) : null
  if (!paneKey || !pane || isCallerAwaitedTab(pane.tabId)) {
    return undefined
  }
  const notify = (waiting: boolean): void =>
    broadcastToAllWindows(WSL_SLOW_START_CHANNEL, { paneKey, waiting } satisfies WslSlowStartNotice)
  const refuseIfClosed = (): void => refuseClosedPaneSpawn(store, pane.tabId, pane.leafId)
  return (cancel) => {
    const leaveIfAwaited = (tabId: string): void => {
      if (tabId === pane.tabId && isCallerAwaitedTab(tabId)) {
        cancel(new Error('Legacy WSL auth drain inspect failed (timeout)'))
      }
    }
    const leaveIfClosed = (): void => {
      try {
        refuseIfClosed()
      } catch (error) {
        cancel(error instanceof Error ? error : new Error(String(error)))
      }
    }
    const forgetCaller = onCallerAwaitedTab(leaveIfAwaited)
    const forgetClose = onPaneFenced((closed) => closed === paneKey && leaveIfClosed())
    const forgetShutdown = onHostShutdown(() => cancel(new LocalPtyHostShuttingDownError()))
    notify(true)
    leaveIfClosed()
    leaveIfAwaited(pane.tabId)
    return () => {
      forgetCaller()
      forgetClose()
      forgetShutdown()
      notify(false)
      refuseIfClosed()
    }
  }
}
