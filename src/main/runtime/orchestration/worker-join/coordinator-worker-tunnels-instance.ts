import type { CoordinatorWorkerTunnels } from './coordinator-worker-tunnels'

// Set once by wireWorkerJoin; kept apart from the wiring so readers do not import what it starts.
let tunnels: CoordinatorWorkerTunnels | null = null

/** The coordinator's open worker tunnels; null until wired. */
export function coordinatorWorkerTunnels(): CoordinatorWorkerTunnels | null {
  return tunnels
}

export function setCoordinatorWorkerTunnels(value: CoordinatorWorkerTunnels): void {
  tunnels = value
}
