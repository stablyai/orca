import {
  isWslDistroRunning,
  noteWslDistrosRunning,
  wasWslDistroMayHaveStoppedSince
} from './wsl-background-distro-gate'

/**
 * A user act begun at `actStartedAt` succeeded in `distro`, so work waiting for it runs. If the
 * distro may have stopped while the act ran, that work would start it again: a new list decides,
 * and one that names the distro releases the work itself.
 */
export function releaseWslDistroWorkAfterAct(distro: string, actStartedAt: number): void {
  if (wasWslDistroMayHaveStoppedSince(distro, actStartedAt)) {
    void isWslDistroRunning(distro, { startedAfter: performance.now() })
    return
  }
  noteWslDistrosRunning([distro])
}
