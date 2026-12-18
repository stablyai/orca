import { childProcessHasExited } from '@orca/process-host/process-tree-termination'
import {
  sameEndpointIdentity,
  type DaemonPidOwner
} from '../endpoint/identity/daemon-endpoint-incarnation'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import { DaemonEndpointOwnershipError } from './daemon-endpoint-adoption'
import { isTargetDaemonProcessExited } from './daemon-endpoint-exit-wait'
import {
  cleanupFailedChildLease,
  launchedDaemonHandle,
  type LaunchedDaemonChild
} from './daemon-launched-child'
import type { DaemonProcessHandle } from './daemon-spawner'
import type { OnIncumbentReplacedCallback } from './daemon-spawner-types'

export function resolvePreflightCallerGuard(options: {
  restartOwner?: DaemonEndpointIdentity | null
  restartOwnerStopped?: boolean
  knownOwner?: DaemonPidOwner | null
}): DaemonPidOwner | null {
  if (!options.restartOwnerStopped) {
    return options.restartOwner ?? options.knownOwner ?? null
  }
  return options.knownOwner &&
    (!options.restartOwner || !sameEndpointIdentity(options.knownOwner, options.restartOwner))
    ? options.knownOwner
    : null
}

export function resolvePreflightRequiredNonce(
  restartOwner: DaemonEndpointIdentity | null | undefined,
  expectedOwner: DaemonPidOwner | null
): string | undefined {
  return restartOwner && expectedOwner && sameEndpointIdentity(restartOwner, expectedOwner)
    ? restartOwner.launchNonce
    : undefined
}

export function throwPreflightPreserveError(params: {
  error: unknown
  unprovenOwners?: readonly (DaemonPidOwner | null | undefined)[]
  requireOwnershipError?: boolean
  signal?: AbortSignal
  blocked: boolean
  ownershipError: (message: string) => DaemonEndpointOwnershipError
  onIncumbentReplaced?: OnIncumbentReplacedCallback
}): never {
  let hasOwner = false
  for (const owner of params.unprovenOwners ?? []) {
    if (owner) {
      hasOwner = true
      params.onIncumbentReplaced?.(owner, { unprovenLiveOwner: true })
    }
  }
  params.signal?.throwIfAborted()
  if (
    params.blocked ||
    ((hasOwner || params.requireOwnershipError) &&
      !(params.error instanceof DaemonEndpointOwnershipError))
  ) {
    throw params.ownershipError(
      params.blocked
        ? 'Daemon replacement aborted: a restart blocked adoption of the existing daemon'
        : 'Daemon replacement aborted: the existing daemon could not be confirmed stopped'
    )
  }
  throw params.error
}

export function assertNoLiveGuardBeforeSpawn(
  getKnownOwner: (() => DaemonPidOwner | null) | undefined,
  onIncumbentReplaced?: OnIncumbentReplacedCallback
): void {
  if (!getKnownOwner) {
    return
  }
  const cleared = new Set<string>()
  for (let i = 0; i < 64; i++) {
    const latestGuard = getKnownOwner()
    if (!latestGuard) {
      return
    }
    const key = `${latestGuard.pid}:${latestGuard.startedAtMs ?? ''}:${latestGuard.launchNonce ?? ''}`
    if (cleared.has(key)) {
      return
    }
    if (isTargetDaemonProcessExited(latestGuard.pid, latestGuard)) {
      cleared.add(key)
      onIncumbentReplaced?.(latestGuard, { confirmedAbsentOnly: true })
      continue
    }
    throw new DaemonEndpointOwnershipError(
      'Daemon replacement aborted: a newer live daemon was observed during startup'
    )
  }
}

export async function leaseOrCleanupLaunchedChild(params: {
  launched: LaunchedDaemonChild
  pidPath: string
  leaseHandle: (
    handle: DaemonProcessHandle,
    opts: { expectedIdentity: DaemonEndpointIdentity }
  ) => Promise<DaemonProcessHandle>
  onIncumbentReplaced?: OnIncumbentReplacedCallback
}): Promise<DaemonProcessHandle> {
  const { launched, pidPath, leaseHandle, onIncumbentReplaced } = params
  try {
    return await leaseHandle(launchedDaemonHandle(launched), {
      expectedIdentity: launched.identity
    })
  } catch (error) {
    let stoppedByHost = false
    try {
      stoppedByHost = await cleanupFailedChildLease(launched, pidPath, error)
    } catch {
      // Retain the live child guard and original lease error even if child termination throws (e.g. EPERM).
    }
    if (stoppedByHost) {
      onIncumbentReplaced?.(launched.identity)
    } else if (!childProcessHasExited(launched.child)) {
      onIncumbentReplaced?.(launched.identity, { unprovenLiveOwner: true })
    }
    throw error
  }
}
