/** IPC for texts an older move left behind. Reads this computer's files only: no host is asked or woken. */
import type { WebContents } from 'electron'
import type { WslMoveRegistrar } from './wsl-move-windows'
import type { WslMoveKeptEdit } from '#shared/wsl-move/wsl-move-kept-edit'
import { errorMessage } from '#shared/errors/error-message'
import type { Store } from '../../persistence/loading-store/store'
import { listWslMoveKeptEdits } from '../../persistence/moving-wsl-projects/desktop-state/wsl-move-kept-edits'
import { hasStayingTextGoneOver } from '../../persistence/moving-wsl-projects/desktop-state/wsl-move-staying-hand-over'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { wslHostsServing } from '../../wsl/host-lifecycle/wsl-host-gate'

export const WSL_MOVE_KEPT_EDITS_CHANNEL = 'wslMove:listKeptEdits'

export function registerWslMoveKeptEditsHandler(
  registrar: WslMoveRegistrar,
  store: Store,
  runtime: OrcaRuntimeService,
  userDataPath: string,
  isMainWindowRenderer: (senderId: number) => boolean
): void {
  registrar.removeHandler(WSL_MOVE_KEPT_EDITS_CHANNEL)
  registrar.handle(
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
          userDataPath,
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
