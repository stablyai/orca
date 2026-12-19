import type { EventProps } from '../../shared/telemetry/telemetry-event-classification'

type Observation = EventProps<'rust_sidecar_worker'>
export type SidecarWorkerOperation = Observation['operation']
export type SidecarWorkerOutcome = Observation['outcome']

let capture: ((props: Observation) => boolean) | undefined
const reported = new Set<string>()

// Only desktop main installs a sink. CLI and standalone hosts never load the telemetry client.
export function setSidecarWorkerTelemetry(track: (props: Observation) => boolean): void {
  reported.clear()
  capture = track
}

export function recordSidecarWorker(
  operation: SidecarWorkerOperation,
  outcome: SidecarWorkerOutcome
): void {
  if (!capture) {
    return
  }
  const key = `${operation}:${outcome}`
  try {
    if (!reported.has(key) && capture({ operation, outcome })) {
      reported.add(key)
    }
  } catch {
    // Observability failures must never interfere with a worker or its fallback.
  }
}
