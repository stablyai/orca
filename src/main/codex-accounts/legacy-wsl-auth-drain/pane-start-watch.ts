import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { physicalWorkspaceOf } from '../../../shared/workspace/identity/person-workspace-key'
import { worktreeIdsEqual } from '../../../shared/worktree/id'
import { refuseClosedPaneSpawn } from '../../ipc/pty/ipc/closed-pane-spawn-refusal'
import { LocalPtyHostShuttingDownError } from '../../ipc/pty/provider/local-startup-promises'
import type { Store } from '../../persistence/loading-store/store'
import { onPaneFenced } from '../../persistence/terminal-topology/pane-ownership/closed-pane-binding-fence'
import { onOwnershipItemGone } from '../../persistence/window-ownership-item-gone'
import {
  isCallerAwaitedTab,
  onCallerAwaitedTab
} from '../../runtime/terminal/view/caller-awaited-tabs'
import { onWorkspaceSleep } from '../../runtime/terminal/stop/workspace-sleep-signal'
import { onHostShutdown } from '../../startup/quit/host-shutdown-state'
import type { SlowWslStartPane } from '../runtime-home/runtime-home-service-types'

export type PaneStartWatch = {
  paneKey: string
  /** Aborted, with the error to show, once nobody should get this pane's terminal any more. */
  signal: AbortSignal
  stop: () => void
}

/** Watches from the launch on, so nothing that ends it can fall between two steps. */
export function watchPaneStart(
  store: Store,
  { paneKey, worktreeId }: SlowWslStartPane
): PaneStartWatch | null {
  const pane = paneKey ? parsePaneKey(paneKey) : null
  if (!paneKey || !pane) {
    return null
  }
  const left = new AbortController()
  const leaveIfClosed = (): void => {
    try {
      refuseClosedPaneSpawn(store, pane.tabId, pane.leafId)
    } catch (error) {
      left.abort(error)
    }
  }
  const leaveIfAwaited = (tabId: string): void => {
    if (tabId === pane.tabId && isCallerAwaitedTab(tabId)) {
      left.abort(new Error('Legacy WSL auth drain inspect failed (timeout)'))
    }
  }
  const leaveWorkspace = (ended: string, reason: string): void => {
    if (
      worktreeId &&
      worktreeIdsEqual(physicalWorkspaceOf(ended), physicalWorkspaceOf(worktreeId))
    ) {
      left.abort(new Error(reason))
    }
  }
  const forgets = [
    onPaneFenced((closed) => closed === paneKey && leaveIfClosed()),
    onCallerAwaitedTab(leaveIfAwaited),
    onWorkspaceSleep((id) =>
      leaveWorkspace(id, 'The workspace was put to sleep before this terminal started.')
    ),
    onOwnershipItemGone((gone) => {
      if (gone.kind === 'workspace' && gone.hostId === LOCAL_EXECUTION_HOST_ID) {
        leaveWorkspace(gone.workspaceKey, 'The workspace was removed before this terminal started.')
      }
    }),
    onHostShutdown(() => left.abort(new LocalPtyHostShuttingDownError()))
  ]
  leaveIfClosed()
  leaveIfAwaited(pane.tabId)
  return {
    paneKey,
    signal: left.signal,
    stop: () => forgets.forEach((forget) => forget())
  }
}
