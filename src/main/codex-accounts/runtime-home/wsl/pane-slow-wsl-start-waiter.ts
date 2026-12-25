import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import {
  WSL_SLOW_START_CHANNEL,
  type WslSlowStartNotice
} from '../../../../shared/terminal/pty/wsl-slow-start-notice'
import { broadcastToAllWindows } from '../../../host/full-window-broadcast-port'
import { refuseClosedPaneSpawn } from '../../../ipc/pty/ipc/closed-pane-spawn-refusal'
import { LocalPtyHostShuttingDownError } from '../../../ipc/pty/provider/local-startup-promises'
import type { Store } from '../../../persistence/loading-store/store'
import { callerAwaitedTabs } from '../../../runtime/terminal/view/caller-awaited-tabs'
import { onHostShutdown } from '../../../startup/quit/host-shutdown-state'
import type { SlowWslStartWaiter } from '../../../wsl/execution/wsl-slow-start-wait'

const TICK_MS = 1_000

/** The launching pane waits out a slow WSL start, saying so, until it closes or Orca quits. */
export function slowWslStartWaiterForPane(
  store: Store,
  paneKey: string | undefined
): SlowWslStartWaiter | undefined {
  const pane = paneKey ? parsePaneKey(paneKey) : null
  if (!paneKey || !pane) {
    return undefined
  }
  const notify = (waiting: boolean): void =>
    broadcastToAllWindows(WSL_SLOW_START_CHANNEL, { paneKey, waiting } satisfies WslSlowStartNotice)
  const refuseIfClosed = (): void => refuseClosedPaneSpawn(store, pane.tabId, pane.leafId)
  return (cancel) => {
    if (callerAwaitedTabs.has(pane.tabId)) {
      cancel(new Error('Legacy WSL auth drain inspect failed (timeout)'))
      return () => {}
    }
    // Repeated, so a window that reloads mid-wait shows it again.
    const tick = (): void => {
      try {
        refuseIfClosed()
      } catch (error) {
        cancel(error instanceof Error ? error : new Error(String(error)))
        return
      }
      notify(true)
    }
    const timer = setInterval(tick, TICK_MS)
    const stopListening = onHostShutdown(() => cancel(new LocalPtyHostShuttingDownError()))
    tick()
    return () => {
      clearInterval(timer)
      stopListening()
      notify(false)
      refuseIfClosed()
    }
  }
}
