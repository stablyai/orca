import {
  noteWslDistrosRunning,
  readWslDistroRunningState,
  wasWslDistroMayHaveStoppedSince
} from './wsl-background-distro-gate'

const listeners = new Set<(distro: string) => void>()

export function onWslTerminalStarted(listener: (distro: string) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * A user act begun at `actStartedAt` succeeded in `distro`, so work waiting for it runs. If the
 * distro may have stopped while the act ran, that work would start it again: a new list decides,
 * and one that names the distro releases the work itself.
 */
export function releaseWslDistroWorkAfterAct(
  distro: string,
  actStartedAt: number,
  source?: 'terminal'
): void {
  if (wasWslDistroMayHaveStoppedSince(distro, actStartedAt)) {
    // One failed list must not leave the work waiting for the next start.
    void readWslDistroRunningState(distro, {
      startedAfter: performance.now(),
      retryUnverifiable: true
    })
    return
  }
  if (source === 'terminal') {
    for (const listener of listeners) {
      listener(distro)
    }
  }
  noteWslDistrosRunning([distro])
}
