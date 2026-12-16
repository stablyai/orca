import { sameEndpointIdentity } from '../../endpoint/identity/daemon-endpoint-incarnation'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'

export class LocalPtyProviderChangedError extends Error {
  constructor() {
    super('Local terminal provider changed during spawn preflight')
    this.name = 'LocalPtyProviderChangedError'
  }
}

export type RestartOptions = {
  elevated?: boolean
  relayOnly?: boolean
  expectedDaemonPid?: number
  confirmedDaemon?: DaemonEndpointIdentity
  confirmedRelay?: DaemonEndpointIdentity
  confirmedRetired?: DaemonEndpointIdentity
  /** A retired daemon may already have left; only a different live owner aborts. */
  endpointMayBeGone?: boolean
}

export type RestartDaemonResult =
  | { status: 'restarted' | 'stale' | 'partial'; killedCount: number; adopted?: never }
  | {
      status: 'confirmation-required'
      killedCount: number
      adopted: DaemonEndpointIdentity | undefined
      retired?: DaemonEndpointIdentity
      adoptedRelay?: DaemonEndpointIdentity
    }

export class DaemonRestartConflictError extends Error {}

function sameRequest(left: RestartOptions, right: RestartOptions): boolean {
  const sameOwner = (a?: DaemonEndpointIdentity, b?: DaemonEndpointIdentity) =>
    a && b ? sameEndpointIdentity(a, b) : a === b
  return (
    left.relayOnly === right.relayOnly &&
    left.elevated === right.elevated &&
    left.expectedDaemonPid === right.expectedDaemonPid &&
    !!left.endpointMayBeGone === !!right.endpointMayBeGone &&
    sameOwner(left.confirmedRetired, right.confirmedRetired) &&
    sameOwner(left.confirmedDaemon, right.confirmedDaemon) &&
    sameOwner(left.confirmedRelay, right.confirmedRelay)
  )
}

let restartInFlight: { options: RestartOptions; result: Promise<RestartDaemonResult> } | null = null

export function isElevatedDaemonRestartInFlight(): boolean {
  return restartInFlight?.options.elevated === true
}

export function isDaemonRestartInFlight(): boolean {
  return restartInFlight !== null
}

/** Wait for the current restart, suppressing its failure; undefined when idle. */
export function settledDaemonRestart(): Promise<void> | undefined {
  return restartInFlight?.result.then(
    () => undefined,
    () => undefined
  )
}

export function runCoalescedDaemonRestart(
  options: RestartOptions,
  run: () => Promise<RestartDaemonResult>
): Promise<RestartDaemonResult> {
  if (restartInFlight) {
    return sameRequest(restartInFlight.options, options)
      ? restartInFlight.result
      : Promise.reject(
          new DaemonRestartConflictError('A different terminal restart is in progress')
        )
  }
  const result = run().finally(() => {
    restartInFlight = null
  })
  restartInFlight = { options, result }
  return result
}
