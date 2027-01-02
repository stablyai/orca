import type { OrcaRuntimeService } from '../../../orca-runtime'
import { onHostShutdown } from '../../../../host/host-shutdown-state'
import { readDispatchUsageCutoffConfig } from './worker-dispatch-usage-cutoff'
import type { DispatchUsageClients } from './worker-dispatch-usage-cutoff-host'

let stopArmed: (() => void) | null = null

/** Starts this process's one usage kill-switch, replacing any earlier one. Loads nothing unless a threshold is set. */
export function armWorkerDispatchUsageCutoff(
  runtime: OrcaRuntimeService,
  clients: DispatchUsageClients
): () => void {
  stopArmed?.()
  stopArmed = null
  if (!readDispatchUsageCutoffConfig().enabled) {
    return () => {}
  }
  let stopped = false
  let stopWatching: (() => void) | null = null
  const stop = (): void => {
    stopped = true
    stopWatching?.()
  }
  stopArmed = stop
  const forgetShutdown = onHostShutdown(stop)
  void import('./worker-dispatch-usage-cutoff-host')
    .then(({ hostWorkerDispatchUsageCutoff }) => {
      if (!stopped) {
        stopWatching = hostWorkerDispatchUsageCutoff(runtime, clients)
      }
    })
    .catch((error: unknown) => {
      console.warn('[orchestration] per-dispatch usage cutoff did not start', error)
    })
  return () => {
    forgetShutdown()
    stop()
  }
}
