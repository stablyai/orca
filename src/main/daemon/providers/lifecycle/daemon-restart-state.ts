import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'

export class LocalPtyProviderChangedError extends Error {
  constructor() {
    super('Local terminal provider changed during spawn preflight')
    this.name = 'LocalPtyProviderChangedError'
  }
}

export type RestartOptions = {
  expectedDaemonPid?: number
  confirmedDaemon?: DaemonEndpointIdentity
  confirmedRelay?: DaemonEndpointIdentity
  /** A retired daemon may already have left; only a different live owner aborts. */
  endpointMayBeGone?: boolean
}

export type RestartDaemonResult = {
  killedCount: number
  /** Both generations belong to one confirmation, including after the dialog is dismissed. */
  adopted?: DaemonEndpointIdentity
  adoptedRelay?: DaemonEndpointIdentity
}

let restartInFlight: Promise<RestartDaemonResult> | null = null

export function isDaemonRestartInFlight(): boolean {
  return restartInFlight !== null
}

/** Wait for the current restart, suppressing its failure; undefined when idle. */
export function settledDaemonRestart(): Promise<void> | undefined {
  return restartInFlight?.then(
    () => undefined,
    () => undefined
  )
}

export function runCoalescedDaemonRestart(
  run: () => Promise<RestartDaemonResult>
): Promise<RestartDaemonResult> {
  if (restartInFlight) {
    return restartInFlight
  }
  restartInFlight = run().finally(() => {
    restartInFlight = null
  })
  return restartInFlight
}
