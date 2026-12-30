import { childProcessHasExited } from '@orca/process-host/process-tree-termination'
import {
  sameEndpointIdentity,
  type DaemonPidOwner
} from '../endpoint/identity/daemon-endpoint-incarnation'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import * as endpointProbe from '../endpoint/publication/daemon-endpoint-probe'
import { DaemonEndpointOwnershipError } from './daemon-endpoint-adoption'
import {
  isDaemonProcessConfirmedExited,
  isTargetDaemonProcessExited
} from './daemon-endpoint-exit-wait'
import { launchedDaemonHandle, type LaunchedDaemonChild } from './daemon-launched-child'
import { cleanupFailedChildLease } from './daemon-failed-child-lease'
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
  const seen: DaemonPidOwner[] = []
  for (const owner of params.unprovenOwners ?? []) {
    if (owner && !seen.some((prev) => sameEndpointIdentity(prev, owner))) {
      seen.push(owner)
      params.onIncumbentReplaced?.(owner, { unprovenLiveOwner: true })
    }
  }
  const hasOwner = seen.length > 0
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

/** Last-instant recheck for an owner first seen after `settleLaunchGuardsBeforeSpawn` resolved the known ones. */
export function assertNoLiveGuardBeforeSpawn(
  getKnownOwner: (() => DaemonPidOwner | null) | undefined,
  onIncumbentReplaced?: OnIncumbentReplacedCallback,
  settled: readonly DaemonPidOwner[] = []
): void {
  if (!getKnownOwner) {
    return
  }
  const cleared = new Set<string>()
  for (let i = 0; i < 64; i++) {
    const latestGuard = getKnownOwner()
    if (!latestGuard || settled.some((prev) => sameEndpointIdentity(prev, latestGuard))) {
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

/** Only a staged macOS handover can decline, so any other launch has a child. */
export function requireLaunchedDaemonChild(
  spawned: { kind: 'child'; launched: LaunchedDaemonChild } | { kind: 'declined' }
): LaunchedDaemonChild {
  if (spawned.kind === 'declined') {
    throw new Error('A daemon launch was declined outside a staged macOS handover')
  }
  return spawned.launched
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

export function createProbeOwnerTracker(
  incumbent: DaemonPidOwner | null | undefined,
  onIncumbentReplaced?: OnIncumbentReplacedCallback
) {
  const owners: DaemonPidOwner[] = []
  const note = (owner: DaemonPidOwner): void => {
    if (!owners.some((prev) => sameEndpointIdentity(prev, owner))) {
      owners.push(owner)
    }
    if (!incumbent || !sameEndpointIdentity(incumbent, owner)) {
      onIncumbentReplaced?.(owner, { unprovenLiveOwner: true })
    }
  }
  return { owners, note }
}

export function mayReplacePreflightIncumbent(
  aborted: boolean,
  options: {
    restartOwner?: DaemonPidOwner | null
    restartOwnerStopped?: boolean
    isRestartInFlight?: () => boolean
  },
  incumbent: DaemonPidOwner | null,
  onBlockedByRestart: () => void
): boolean {
  if (aborted) {
    return false
  }
  if (options.restartOwner === undefined) {
    if (options.isRestartInFlight?.() === true) {
      onBlockedByRestart()
      return false
    }
    return true
  }
  return (
    !options.restartOwnerStopped &&
    !!options.restartOwner &&
    !!incumbent &&
    sameEndpointIdentity(options.restartOwner, incumbent)
  )
}

/** A reconnect can launch after exit, but must never stop an incumbent that lost its socket. */
export async function canLaunchAfterPreservedExit(
  socketPath: string,
  pidPath: string,
  pid?: number
): Promise<boolean> {
  return (
    endpointProbe.endpointIsProvenDead(await endpointProbe.probeSocketConnect(socketPath)) &&
    (await isDaemonProcessConfirmedExited(pidPath, pid))
  )
}

export async function canRecoverProvenDeadObserved(
  mayReplace: boolean,
  attributedReason: unknown,
  socketPath: string
): Promise<boolean> {
  return (
    mayReplace &&
    attributedReason !== null &&
    endpointProbe.endpointIsProvenDead(await endpointProbe.probeSocketConnect(socketPath))
  )
}

export function markObservedOwnersUnproven(
  owners: readonly (DaemonPidOwner | null | undefined)[],
  onIncumbentReplaced?: OnIncumbentReplacedCallback
): void {
  for (const owner of owners) {
    if (owner) {
      onIncumbentReplaced?.(owner, { unprovenLiveOwner: true })
    }
  }
}

export function allObservedMatchIncumbent(
  incumbent: DaemonPidOwner | null,
  owners: readonly (DaemonPidOwner | null | undefined)[]
): boolean {
  return (
    incumbent !== null && owners.every((owner) => !owner || sameEndpointIdentity(incumbent, owner))
  )
}

export function retainDifferingObservedOwners(
  handle: DaemonProcessHandle,
  owners: readonly (DaemonPidOwner | null | undefined)[],
  onIncumbentReplaced?: OnIncumbentReplacedCallback
): DaemonProcessHandle {
  const adopted = handle.observedIdentity
  if (!adopted || !onIncumbentReplaced) {
    return handle
  }
  const seen: DaemonPidOwner[] = [adopted]
  for (const owner of owners) {
    if (owner && !seen.some((prev) => sameEndpointIdentity(prev, owner))) {
      seen.push(owner)
      onIncumbentReplaced(owner, { unprovenLiveOwner: true })
    }
  }
  return handle
}

export async function countDaemonSessionsWithGrace(params: {
  countSessions: () => Promise<number | null>
  probeSocket: (timeoutMs: number) => Promise<boolean>
  probeTimeoutMs: number
  recoveryDeadlineMs: number
  maxGraceRetries: number
  healthRejected: boolean
}): Promise<{ liveSessionCount: number | null; graceRetry: number }> {
  let liveSessionCount = await params.countSessions()
  let graceRetry = 0
  while (
    liveSessionCount === null &&
    !params.healthRejected &&
    graceRetry < params.maxGraceRetries &&
    Date.now() < params.recoveryDeadlineMs &&
    (await params.probeSocket(
      Math.max(1, Math.min(params.probeTimeoutMs, params.recoveryDeadlineMs - Date.now()))
    ))
  ) {
    liveSessionCount = await params.countSessions()
    graceRetry++
  }
  return { liveSessionCount, graceRetry }
}

export async function rescuePreserveAfterLaunchError(params: {
  socketPath: string
  signal?: AbortSignal
  probeSocket: (socketPath: string) => Promise<boolean>
  preserveDaemon: (mode?: 'degraded-new-pty-fallback') => Promise<DaemonProcessHandle>
}): Promise<DaemonProcessHandle | null> {
  if (params.signal?.aborted || !(await params.probeSocket(params.socketPath))) {
    return null
  }
  console.warn(
    '[daemon] DEGRADED MODE: adopting the daemon that owns the endpoint after a replacement could not publish onto it. Existing sessions keep working; fresh terminals run on the local provider WITHOUT daemon persistence until you restart the daemon (Manage Sessions → Restart).'
  )
  try {
    return await params.preserveDaemon('degraded-new-pty-fallback')
  } catch {
    return null
  }
}
