/** IPC for texts an older move left behind. Reads this computer's files only: no host is asked or woken. */
import { ipcMain, type WebContents } from 'electron'
import type { WslMoveKeptEdit } from '../../../shared/wsl-move/wsl-move-kept-edit'
import { errorMessage } from '../../../shared/errors/error-message'
import type { Store } from '../../persistence/loading-store/store'
import { listWslMoveKeptEdits } from '../../persistence/moving-wsl-projects/desktop-state/wsl-move-kept-edits'
import { hasStayingTextGoneOver } from '../../persistence/moving-wsl-projects/desktop-state/wsl-move-staying-hand-over'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { wslHostsServing } from '../../wsl/host-lifecycle/wsl-host-gate'

export const WSL_MOVE_KEPT_EDITS_CHANNEL = 'wslMove:listKeptEdits'

export function registerWslMoveKeptEditsHandler(
  store: Store,
  runtime: OrcaRuntimeService,
  getUserDataPath: () => string,
  isMainWindowRenderer: (senderId: number) => boolean
): void {
  ipcMain.removeHandler(WSL_MOVE_KEPT_EDITS_CHANNEL)
  ipcMain.handle(
    WSL_MOVE_KEPT_EDITS_CHANNEL,
    async (event: { sender?: Pick<WebContents, 'id'> }): Promise<WslMoveKeptEdit[]> => {
      if (!wslHostsServing() || !event.sender || !isMainWindowRenderer(event.sender.id)) {
        return []
      }
      const { partitions } = runtime.parts.layout.remoteServerLayouts
      await partitions.ready()
      try {
        return listWslMoveKeptEdits(
          store,
          getUserDataPath(),
          (environmentId, migrationId) =>
            partitions.overlay.isMoveHandedOver(environmentId, migrationId),
          (cutover, owner) =>
            hasStayingTextGoneOver(
              partitions.overlay.handedOverMoves(cutover.destinationEnvironmentId),
              cutover,
              owner
            )
        )
      } catch (error) {
        console.warn('[wsl-move] Could not list texts older moves left:', errorMessage(error))
        // An empty list would read as nothing left to open.
        throw error
      }
    }
  )
}
