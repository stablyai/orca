import type { WslMoveRequest } from '../../../../shared/wsl-move/wsl-move-driver-types'
import {
  WSL_MOVE_CUTOVER_PHASES,
  wslMoveJournalKey
} from '../../../../shared/wsl-move/wsl-move-cutover'
import { listWslMoveCutoverChain } from '../cutover-recovery/wsl-move-cutover-journal'
import { resetWslMoveToZero } from '../cutover-recovery/wsl-move-reset'
import type { WslMoveDriverDeps } from './wsl-move-driver-ports'

/**
 * A move left waiting on a host whose distro is now unregistered can never hear back: the commit,
 * if any, went with the distro's disk. Back to zero, so the projects are usable here again.
 */
export async function resetForUnregisteredDistro(
  deps: WslMoveDriverDeps,
  request: WslMoveRequest
): Promise<boolean> {
  const head = listWslMoveCutoverChain(deps.userDataPath, wslMoveJournalKey(request.distro)).at(-1)
  if (
    !head ||
    WSL_MOVE_CUTOVER_PHASES.indexOf(head.phase) >=
      WSL_MOVE_CUTOVER_PHASES.indexOf('destination-committed') ||
    (await deps
      .isDistroRegistered(request.distro, head.manifest.source.distroGuid)
      .catch(() => null)) !== false
  ) {
    return false
  }
  const reset = await resetWslMoveToZero(
    {
      userDataPath: deps.userDataPath,
      destination: null,
      destinationUnregistered: true,
      now: deps.now
    },
    head.migrationId
  )
  return reset.outcome === 'reset'
}
