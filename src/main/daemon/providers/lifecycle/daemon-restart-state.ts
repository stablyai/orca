import { sameEndpointIdentity } from '../../endpoint/identity/daemon-endpoint-incarnation'
import type { RetiredMacPrimary } from '../../executable-host/macos/macos-retired-primary'
import { DaemonEndpointOwnershipError } from '../../launch/daemon-endpoint-adoption'
import type { DaemonProcessHandle, DaemonSpawner } from '../../launch/daemon-spawner'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'

export class LocalPtyProviderChangedError extends Error {
  constructor() {
    super('Local terminal provider changed during spawn preflight')
    this.name = 'LocalPtyProviderChangedError'
  }
}

export type RestartOptions = {
  elevated?: boolean
  onBeforeDaemonStart?: () => void
  relayOnly?: boolean
  expectedDaemonPid?: number
  confirmedDaemon?: DaemonEndpointIdentity
  /** Confirmed while silent: if it answers now, the user is asked again. */
  onlyIfSilent?: boolean
  confirmedRelay?: DaemonEndpointIdentity
  confirmedRetired?: readonly RetiredMacPrimary[]
  /** A retired daemon may already have left; only a different live owner aborts. */
  endpointMayBeGone?: boolean
}

export type RestartDaemonResult =
  | {
      status: 'restarted' | 'stale' | 'partial'
      killedCount: number
      adopted?: never
      /** Older macOS terminal services left running with their terminals. */
      preserved?: readonly RetiredMacPrimary[]
    }
  | {
      status: 'confirmation-required'
      killedCount: number
      adopted: DaemonEndpointIdentity | undefined
      retired?: readonly RetiredMacPrimary[]
      adoptedRelay?: DaemonEndpointIdentity
    }

export class DaemonRestartConflictError extends Error {}

export function sameRetiredMacPrimaries(
  left: RestartOptions['confirmedRetired'],
  right: RestartOptions['confirmedRetired']
): boolean {
  if (!left || !right) {
    return left === right
  }
  return (
    left.length === right.length &&
    left.every(({ protocol, suffix, owner }, index) => {
      const other = right[index]
      return (
        protocol === other.protocol &&
        suffix === other.suffix &&
        sameEndpointIdentity(owner, other.owner)
      )
    })
  )
}

function sameRequest(left: RestartOptions, right: RestartOptions): boolean {
  const sameOwner = (a?: DaemonEndpointIdentity, b?: DaemonEndpointIdentity) =>
    a && b ? sameEndpointIdentity(a, b) : a === b
  return (
    left.relayOnly === right.relayOnly &&
    left.elevated === right.elevated &&
    left.onlyIfSilent === right.onlyIfSilent &&
    left.expectedDaemonPid === right.expectedDaemonPid &&
    !!left.endpointMayBeGone === !!right.endpointMayBeGone &&
    sameRetiredMacPrimaries(left.confirmedRetired, right.confirmedRetired) &&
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

/** Wait for any concurrent spawner start and abort restart if a newly launched daemon differs from expectedOwner. */
export async function assertRestartSpawnerOwner(
  spawner: Pick<DaemonSpawner, 'waitForIdleStart' | 'getHandle'>,
  expectedOwner: DaemonEndpointIdentity,
  baselineHandle: DaemonProcessHandle | null,
  assertActive: () => void
): Promise<void> {
  await spawner.waitForIdleStart()
  assertActive()
  const handle = spawner.getHandle()
  if (!handle || handle === baselineHandle) {
    return
  }
  const ownerChanged = handle.observedIdentity
    ? !sameEndpointIdentity(handle.observedIdentity, expectedOwner)
    : Boolean(handle.launchNonce && handle.launchNonce !== expectedOwner.launchNonce)
  if (ownerChanged) {
    throw new DaemonEndpointOwnershipError(
      'Terminal restart found a different daemon than expected'
    )
  }
}
