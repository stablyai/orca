import { readFile } from 'node:fs/promises'
import {
  sameEndpointIdentity,
  type DaemonPidOwner
} from '../endpoint/identity/daemon-endpoint-incarnation'
import { parseDaemonPidFile } from '../endpoint/identity/daemon-pid-file-parse'
import { inspectProcessLiveness } from '../endpoint/identity/daemon-process-inspection'
import {
  endpointIsProvenDead,
  probeSocketConnect
} from '../endpoint/publication/daemon-endpoint-probe'
import { DaemonEndpointOwnershipError } from './daemon-endpoint-adoption'
import {
  isDaemonProcessConfirmedExited,
  type DaemonEndpointExitWaitStatus
} from './daemon-endpoint-exit-wait'
import { getDaemonExitClassification, takeLastDaemonExit } from './daemon-exit-record'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import type { DaemonClient } from '../transport/client/daemon-client'
import {
  DAEMON_UNAVAILABLE_RECONNECT_MESSAGE,
  DaemonConnectionLostError,
  DaemonProtocolError,
  DaemonRequestTimeoutError
} from '../protocol/daemon-errors'

import type { OrphanedDaemonCleanupResult } from './daemon-spawner-types'

export const DAEMON_SELF_SHUTDOWN_WAIT_MS = 5_000

export type CleanupDaemonForProtocolOptions = {
  isCanceled?: () => boolean
  /** Only a manual restart of this app's own authenticated launch can recover a hung hello. */
  ownedLaunchNonce?: string
  waitForProcessExit?: boolean
  onShutdownRequested?: () => void
  /** Atomically retire via `shutdownIfIdle`; never kill live sessions or fall back to PID kill. */
  idleOnly?: boolean
  /** Reuse an already-connected adoption client so disconnecting it does not race idle self-retirement. */
  existingClient?: DaemonClient
  /** Leave a reused adoption client connected when shutdownIfIdle declines (busy) so handover/preservation has no zero-client gap. */
  keepClientOnBusy?: boolean
  /** Known incumbent PID used to verify process exit before treating an unconfirmed dead socket as retired. */
  observedPid?: number
  /** Override idle-retire process exit wait (testing). */
  idleRetireWaitMs?: number
  /** Invoked once deliberate retirement is proven (shutdownIfIdle accepted, shutdown acknowledged/cleanly exited, or stale-kill signal confirmed). */
  onShutdownAccepted?: () => void
  /** Invoked once the target daemon is verified exited/stopped (for one-time local PTY/relay teardown). */
  onTargetStopped?: () => void
}

export function safeCallback(fn?: () => void): void {
  try {
    fn?.()
  } catch {
    // Keep teardown/telemetry hooks isolated so listener errors never mask ownership guards.
  }
}

export async function verifyUnackedShutdownExit(params: {
  socketPath: string
  pidPath: string
  observedPid: number | undefined
  target: DaemonEndpointIdentity | null
  error: unknown
  options?: Pick<CleanupDaemonForProtocolOptions, 'onShutdownAccepted' | 'onTargetStopped'>
}): Promise<{ shutdownAccepted: boolean }> {
  if (params.observedPid === undefined) {
    throw params.error
  }
  const waitResult = await waitForShutdownExitOrTakeover(
    params.socketPath,
    params.pidPath,
    params.observedPid,
    params.target,
    { waitForProcessExit: true }
  )
  if (waitResult.status === 'timeout') {
    throw params.error
  }
  if (!waitResult.targetExited) {
    throw new DaemonEndpointOwnershipError(
      'Daemon cleanup aborted: the endpoint is owned by a different daemon than expected'
    )
  }
  // Let any already-reaped local child 'exit' callback fire before classifying clean shutdown vs crash.
  await new Promise<void>((resolve) => setImmediate(resolve))
  const exitMatch = {
    pid: params.observedPid,
    launchNonce: params.target?.launchNonce ?? null,
    startedAtMs: params.target?.startedAtMs ?? null
  }
  let shutdownAccepted = false
  if (getDaemonExitClassification(exitMatch) === 'clean') {
    takeLastDaemonExit(undefined, exitMatch)
    shutdownAccepted = true
  }
  if (waitResult.status === 'replaced') {
    if (shutdownAccepted) {
      safeCallback(params.options?.onShutdownAccepted)
    }
    safeCallback(params.options?.onTargetStopped)
    throw new DaemonEndpointOwnershipError(
      'Daemon cleanup aborted: the endpoint is owned by a different daemon than expected'
    )
  }
  return { shutdownAccepted }
}

export async function settleNonIdleShutdownExit(params: {
  socketPath: string
  pidPath: string
  observedPid: number | undefined
  target: DaemonEndpointIdentity | null
  shutdownAccepted: boolean
  unackedShutdownVerified: boolean
  options?: Pick<
    CleanupDaemonForProtocolOptions,
    'waitForProcessExit' | 'onShutdownAccepted' | 'onTargetStopped'
  >
}): Promise<void> {
  if (!params.unackedShutdownVerified) {
    const waitResult = await waitForShutdownExitOrTakeover(
      params.socketPath,
      params.pidPath,
      params.observedPid,
      params.target,
      {
        waitForProcessExit: params.options?.waitForProcessExit,
        acceptUnlinkedAfterRetire: params.observedPid === process.pid
      }
    )
    if (waitResult.status === 'replaced') {
      if (waitResult.targetExited) {
        if (params.shutdownAccepted) {
          safeCallback(params.options?.onShutdownAccepted)
        }
        safeCallback(params.options?.onTargetStopped)
      }
      throw new DaemonEndpointOwnershipError(
        'Daemon cleanup aborted: the endpoint is owned by a different daemon than expected'
      )
    }
    if (waitResult.status !== 'exited') {
      // Require endpoint shutdown before replacement; the old daemon may still be disposing terminals.
      throw new Error('Timed out waiting for daemon self-shutdown')
    }
  }
  if (params.shutdownAccepted) {
    safeCallback(params.options?.onShutdownAccepted)
  }
  safeCallback(params.options?.onTargetStopped)
}

export function toUnackedExitResult(
  waitStatus: 'exited' | 'replaced' | 'timeout',
  exitedOutcome?: 'retired'
): OrphanedDaemonCleanupResult {
  if (waitStatus === 'exited') {
    return {
      cleaned: true,
      killedCount: 0,
      ...(exitedOutcome ? { idleOutcome: exitedOutcome } : {})
    }
  }
  return {
    cleaned: false,
    killedCount: 0,
    ...(waitStatus === 'replaced' ? { idleOutcome: 'replaced' as const } : {})
  }
}

export function isIdleCleanupDisconnectError(error: unknown): boolean {
  if (error instanceof DaemonEndpointOwnershipError || error instanceof DaemonRequestTimeoutError) {
    return false
  }
  if (error instanceof DaemonConnectionLostError) {
    return true
  }
  if (error instanceof DaemonProtocolError) {
    return (
      error.message === DAEMON_UNAVAILABLE_RECONNECT_MESSAGE ||
      error.message === 'Connection closed before hello response' ||
      error.message === 'Control socket closed during connection'
    )
  }
  const code =
    typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
      ? error.code
      : ''
  return (
    code === 'ENOENT' ||
    code === 'ECONNREFUSED' ||
    code === 'ECONNRESET' ||
    code === 'EPIPE' ||
    code === 'EOF'
  )
}

export async function readPidRecord(pidPath: string) {
  try {
    const contents = await readFile(pidPath, 'utf8')
    const parsed = parseDaemonPidFile(contents)
    return parsed && Number.isSafeInteger(parsed.pid) && parsed.pid > 0
      ? { owner: parsed, contents }
      : null
  } catch {
    return null
  }
}

function isTargetDaemonProcessExited(
  observedPid: number | undefined,
  target?: DaemonPidOwner | null
): boolean {
  if (
    observedPid !== undefined &&
    getDaemonExitClassification({
      pid: observedPid,
      launchNonce: target?.launchNonce ?? null,
      startedAtMs: target?.startedAtMs ?? null
    }) !== 'unknown'
  ) {
    return true
  }
  return (
    observedPid !== undefined &&
    observedPid !== process.pid &&
    inspectProcessLiveness(observedPid).status === 'exited'
  )
}

async function hasDifferentLiveOwnerInPidFile(
  pidPath: string,
  observedPid: number | undefined,
  target?: DaemonPidOwner | null
): Promise<boolean> {
  const current = await readPidRecord(pidPath)
  if (!current || inspectProcessLiveness(current.owner.pid).status === 'exited') {
    return false
  }
  if (target) {
    // A bare legacy record for the same PID without metadata does not prove a different owner.
    if (
      current.owner.pid === target.pid &&
      current.owner.startedAtMs === null &&
      !current.owner.launchNonce
    ) {
      return false
    }
    return !sameEndpointIdentity(target, current.owner)
  }
  return observedPid !== undefined && current.owner.pid !== observedPid
}

export type ShutdownExitWaitResult = {
  status: DaemonEndpointExitWaitStatus
  targetExited: boolean
}

/** Wait for a targeted non-idle daemon to release its endpoint, separating process exit proof from ownership change. */
export async function waitForShutdownExitOrTakeover(
  socketPath: string,
  pidPath: string,
  observedPid: number | undefined,
  target: DaemonPidOwner | null | undefined,
  options?: { waitForProcessExit?: boolean; acceptUnlinkedAfterRetire?: boolean }
): Promise<ShutdownExitWaitResult> {
  const checkDeadEndpoint = async (): Promise<ShutdownExitWaitResult | null> => {
    if (!options?.waitForProcessExit) {
      return { status: 'exited', targetExited: true }
    }
    if (
      await isDaemonProcessConfirmedExited(pidPath, observedPid, {
        acceptUnlinkedAfterRetire: options.acceptUnlinkedAfterRetire
      })
    ) {
      return { status: 'exited', targetExited: true }
    }
    const targetExited = isTargetDaemonProcessExited(observedPid, target)
    if (await hasDifferentLiveOwnerInPidFile(pidPath, observedPid, target)) {
      return { status: 'replaced', targetExited }
    }
    if (
      targetExited &&
      (await isDaemonProcessConfirmedExited(pidPath, undefined, {
        acceptUnlinkedAfterRetire: true
      }))
    ) {
      // Honor matching watched exit evidence even if observedPid was reused by an unrelated process.
      return { status: 'exited', targetExited: true }
    }
    return null
  }
  const checkOnce = async (): Promise<ShutdownExitWaitResult | null> => {
    const outcome = await probeSocketConnect(socketPath)
    if (endpointIsProvenDead(outcome)) {
      return checkDeadEndpoint()
    }
    if (outcome === 'connected') {
      if (isTargetDaemonProcessExited(observedPid, target)) {
        // Re-probe after confirming exit so an incumbent that accepted the first probe then exited is not mistaken for takeover.
        const recheck = await probeSocketConnect(socketPath)
        if (endpointIsProvenDead(recheck)) {
          return checkDeadEndpoint()
        }
        return recheck === 'connected' ? { status: 'replaced', targetExited: true } : null
      }
      if (await hasDifferentLiveOwnerInPidFile(pidPath, observedPid, target)) {
        return { status: 'replaced', targetExited: false }
      }
    }
    return null
  }
  const deadline = Date.now() + DAEMON_SELF_SHUTDOWN_WAIT_MS
  while (Date.now() < deadline) {
    const result = await checkOnce()
    if (result) {
      return result
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return (await checkOnce()) ?? { status: 'timeout', targetExited: false }
}
