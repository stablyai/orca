/** Production ports for R38: the moved distros to check at startup, and the Move to a new host. */
import { WSL_MOVE_CUTOVER_PHASES } from '../../../shared/wsl-move/wsl-move-cutover'
import { scanWslMoveCutovers } from '../../persistence/moving-wsl-projects/cutover-recovery/wsl-move-cutover-journal'
import {
  releaseWslMovesForNewHost,
  type WslMoveNewHostRelease
} from '../../persistence/moving-wsl-projects/cutover-recovery/wsl-move-new-host-release'
import type { WslMoveDriverDeps } from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-ports'
import {
  holdWslMoveWindowWrites,
  reloadWslMoveWindowWithWritesHeld
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-window-write-hold'

const COMMITTED_FROM = WSL_MOVE_CUTOVER_PHASES.indexOf('destination-committed')

/** One name per distro with a committed move. */
export function movedWslDistros(userDataPath: string): string[] {
  const byKey = new Map<string, string>()
  for (const cutover of scanWslMoveCutovers(userDataPath)) {
    if (WSL_MOVE_CUTOVER_PHASES.indexOf(cutover.phase) >= COMMITTED_FROM) {
      byKey.set(cutover.journalKey, cutover.manifest.source.distro)
    }
  }
  return [...byKey.values()]
}

export function releaseWslMovesForNewHostNow(
  userDataPath: string,
  distro: string,
  driverDeps: () => WslMoveDriverDeps
): Promise<WslMoveNewHostRelease> {
  return releaseWslMovesForNewHost(userDataPath, distro, {
    readHost: async () => {
      const host = await driverDeps().connectHost(distro)
      return host
        ? {
            holding: await host.readHolding(),
            ...(host.distroGuid ? { distroGuid: host.distroGuid } : {})
          }
        : null
    },
    reloadWindow: () =>
      new Promise<void>((resolve) => {
        holdWslMoveWindowWrites()
        reloadWslMoveWindowWithWritesHeld(resolve)
      })
  })
}
