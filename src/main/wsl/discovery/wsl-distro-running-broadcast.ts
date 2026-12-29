import { broadcastToAllWindows } from '../../host/full-window-broadcast-port'

const PREFLIGHT_WSL_DISTRO_RUNNING_CHANNEL = 'preflight:wslDistroRunning'

const pendingBroadcasts = new Set<string>()

/** Tells every renderer `distro` runs, so it re-asks what that distro refused while stopped. */
export function broadcastWslDistroRunning(distro: string): void {
  // Several re-asks for one distro drain together: one signal makes every renderer re-read once.
  if (pendingBroadcasts.has(distro)) {
    return
  }
  pendingBroadcasts.add(distro)
  queueMicrotask(() => {
    pendingBroadcasts.delete(distro)
    broadcastToAllWindows(PREFLIGHT_WSL_DISTRO_RUNNING_CHANNEL, distro)
  })
}
