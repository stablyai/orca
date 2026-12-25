import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  WORKSPACE_GONE_BEFORE_START,
  WORKSPACE_SLEPT_BEFORE_START
} from '../../../shared/terminal/pty/wsl-slow-start-notice'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { physicalWorkspaceOf } from '../../../shared/workspace/identity/person-workspace-key'
import { getRepoIdFromWorktreeId, worktreeIdsEqual } from '../../../shared/worktree/id'
import { refuseClosedPaneSpawn } from '../../ipc/pty/ipc/closed-pane-spawn-refusal'
import { LocalPtyHostShuttingDownError } from '../../ipc/pty/provider/local-startup-promises'
import type { Store } from '../../persistence/loading-store/store'
import { onPaneFenced } from '../../persistence/terminal-topology/pane-ownership/closed-pane-binding-fence'
import { onOwnershipItemGone } from '../../persistence/window-ownership-item-gone'
import {
  isCallerAwaitedTab,
  onCallerAwaitedTab
} from '../../runtime/terminal/view/caller-awaited-tabs'
import {
  justSleptWorkspaces,
  onWorkspaceSleep
} from '../../runtime/terminal/stop/workspace-sleep-signal'
import { onHostShutdown } from '../../startup/quit/host-shutdown-state'

export type PaneStartWatch = {
  paneKey: string
  /** Aborted, with the error to show, once nobody should get this pane's terminal any more. */
  signal: AbortSignal
  /** The start outwaited a slow WSL itself, or shares the drain of one that did. */
  waited?: 'start' | 'drain'
  /** Throws for an ended start that waited; one that met a quick WSL goes on as it always did. */
  throwIfEnded: () => void
  stop: () => void
}

/** A pane that may wait for a slow WSL start, and the workspace whose sleep or removal ends that. */
export type SlowWslStartPane = { paneKey: string | null; worktreeId?: string }

/** Watches from the launch on, so nothing that ends it can fall between two steps. */
export function watchPaneStart(
  store: Store | undefined,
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
  const callerAwaits = new Error('Legacy WSL auth drain inspect failed (timeout)')
  const leaveIfAwaited = (tabId: string): void => {
    if (tabId === pane.tabId && isCallerAwaitedTab(tabId)) {
      left.abort(callerAwaits)
    }
  }
  const leaveIfSlept = (slept: string): void => {
    if (worktreeId && worktreeIdsEqual(slept, worktreeId)) {
      left.abort(new Error(WORKSPACE_SLEPT_BEFORE_START))
    }
  }
  const workspace = worktreeId ? physicalWorkspaceOf(worktreeId) : null
  const forgets = [
    onPaneFenced((closed) => closed === paneKey && leaveIfClosed()),
    onCallerAwaitedTab(leaveIfAwaited),
    onWorkspaceSleep(leaveIfSlept),
    onOwnershipItemGone((gone) => {
      if (
        workspace &&
        gone.hostId === LOCAL_EXECUTION_HOST_ID &&
        ((gone.kind === 'workspace' && worktreeIdsEqual(gone.workspaceKey, workspace)) ||
          (gone.kind === 'project' && gone.repoId === getRepoIdFromWorktreeId(workspace)))
      ) {
        left.abort(new Error(WORKSPACE_GONE_BEFORE_START))
      }
    }),
    onHostShutdown(() => left.abort(new LocalPtyHostShuttingDownError()))
  ]
  leaveIfClosed()
  justSleptWorkspaces().forEach(leaveIfSlept)
  leaveIfAwaited(pane.tabId)
  const watch: PaneStartWatch = {
    paneKey,
    signal: left.signal,
    throwIfEnded: () => {
      // Sharing a drain only is no wait: a caller's tab goes on, as it does with a quick WSL.
      if (watch.waited === 'start' || (watch.waited && left.signal.reason !== callerAwaits)) {
        left.signal.throwIfAborted()
      }
    },
    stop: () => forgets.forEach((forget) => forget())
  }
  return watch
}
