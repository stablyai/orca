import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { MainHandleCloseHost } from '../../session-tabs/layout/main-handle-close'
import type { ExplicitClosePtyStops } from '../../session-tabs/terminal-retirement/explicit-terminal-close-pty-stops'
import type { SessionTabClosingDeps } from './session-tab-closing-contract'

/** What a close through a terminal's handle reads and stops when main's layout holds the pane. */
export function mainHandleCloseHost(
  {
    mainSurfaces,
    records,
    ptyHost,
    sessions,
    layout,
    workers
  }: Pick<
    SessionTabClosingDeps,
    'mainSurfaces' | 'records' | 'ptyHost' | 'sessions' | 'layout' | 'workers'
  >,
  stops: ExplicitClosePtyStops,
  handle: string
): MainHandleCloseHost {
  return {
    surfaces: mainSurfaces.started,
    livePty: () => records.getLivePtyForHandle(handle)?.pty ?? null,
    liveLeaf: () => records.getLiveLeafForHandle(handle).leaf,
    remoteSessionIdOf: (worktreeId, tabId) =>
      sessions.getWorkspaceSessionForWorktree(worktreeId)?.remoteSessionIdsByTabId?.[tabId],
    applyLayoutCommand: (...command) => layout.applyLayoutCommand(...command),
    exited: (ptyId) => ptyHost.getPtyLivenessVerdict(ptyId)?.status === 'exited',
    connectedPtys: () => [...records.ptysById.values()].filter((pty) => pty.connected),
    readInventory: async () => {
      const inventory = await workers().workerExitProof.listHostInventory(LOCAL_EXECUTION_HOST_ID)
      // The in-process provider cannot vouch for a saved terminal that a daemon may still run.
      return inventory && !inventory.inProcessOwner ? new Set(inventory.index.keys()) : null
    },
    controllerHasPty: (ptyId) => ptyHost.ptyController?.hasPty?.(ptyId) === true,
    stop: (ptyIds, addressed) => stops.stop(ptyIds, addressed),
    whileClosing: (ptyIds, close) => ptyHost.closingPtys.hold(stops.captureOwed(ptyIds), close),
    describe: (...close) => stops.describe(...close)
  }
}
