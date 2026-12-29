import { readFile } from 'node:fs/promises'
import { parseDaemonPidFile } from '../endpoint/identity/daemon-pid-file-parse'
import { DaemonEndpointOwnershipError } from './daemon-endpoint-adoption'
import * as exitWait from './daemon-endpoint-exit-wait'
import { deferUnexitedOwnerToPreflight } from './daemon-guard-liveness'
import { claimAndUnlinkDaemonPidFile } from './daemon-pid-cleanup'
import * as probe from '../endpoint/publication/daemon-endpoint-probe'
import { getDaemonExitClassification, takeLastDaemonExit } from './daemon-exit-record'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import { readDaemonConnectionErrorCode } from '../protocol/daemon-connection-error'
import * as errors from '../protocol/daemon-errors'

import type * as spawnerTypes from './daemon-spawner-types'

export type CleanupDaemonForProtocolOptions = spawnerTypes.CleanupDaemonForProtocolOptions
export const DAEMON_SELF_SHUTDOWN_WAIT_MS = 5_000

/** `shutdown` was sent, but the endpoint was still up when the wait ran out; the daemon may be exiting. */
export class DaemonShutdownExitTimeoutError extends Error {
  readonly endedRelayCount: number | undefined

  constructor(endedRelayCount: number | undefined) {
    super('Timed out waiting for daemon self-shutdown')
    this.name = 'DaemonShutdownExitTimeoutError'
    this.endedRelayCount = endedRelayCount
  }
}

const OWNERSHIP_CHANGED_ERROR =
  'Daemon cleanup aborted: the endpoint is owned by a different daemon than expected'

export const safeCallback = (fn?: () => void): void => {
  try {
    fn?.()
  } catch {
    // Keep teardown/telemetry hooks isolated so listener errors never mask ownership guards.
  }
}

const notifyObservedLiveOwner = (
  options: Pick<CleanupDaemonForProtocolOptions, 'onLiveOwnerObserved'> | undefined,
  owner?: exitWait.ShutdownExitWaitResult['observedLiveOwner']
): void => (owner ? safeCallback(() => options?.onLiveOwnerObserved?.(owner)) : undefined)

export async function verifyUnackedShutdownExit(params: {
  socketPath: string
  pidPath: string
  observedPid: number | undefined
  target: DaemonEndpointIdentity | null
  error: unknown
  killedRelayCount?: number
  options?: Pick<
    CleanupDaemonForProtocolOptions,
    'onShutdownAccepted' | 'onTargetStopped' | 'onLiveOwnerObserved'
  >
}): Promise<{ shutdownAccepted: boolean }> {
  if (params.observedPid === undefined) {
    throw params.error
  }
  const waitStartedAt = Date.now()
  const waitResult = await exitWait.waitForShutdownExitOrTakeover(
    params.socketPath,
    params.pidPath,
    params.observedPid,
    params.target,
    DAEMON_SELF_SHUTDOWN_WAIT_MS,
    { waitForProcessExit: true }
  )
  notifyObservedLiveOwner(params.options, waitResult.observedLiveOwner)
  // Let any already-reaped local child 'exit' callback fire before refreshing exit proof and classification.
  await new Promise<void>((resolve) => setImmediate(resolve))
  let targetExited =
    waitResult.targetExited ||
    exitWait.isTargetDaemonProcessExited(params.observedPid, params.target)
  if (!targetExited && waitResult.status === 'replaced') {
    // On lost-reply takeover, honor the full shutdown drain budget so a draining incumbent still completes teardown.
    const remainingMs = Math.max(0, DAEMON_SELF_SHUTDOWN_WAIT_MS - (Date.now() - waitStartedAt))
    targetExited = await exitWait.waitForTargetProcessExit(
      params.observedPid,
      params.target,
      remainingMs
    )
  }
  if (!targetExited) {
    if (waitResult.status === 'replaced') {
      throw new DaemonEndpointOwnershipError(OWNERSHIP_CHANGED_ERROR)
    }
    throw params.error
  }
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
  if (waitResult.status !== 'exited') {
    if (shutdownAccepted) {
      safeCallback(params.options?.onShutdownAccepted)
    }
    safeCallback(() =>
      params.options?.onTargetStopped?.({ killedRelayCount: params.killedRelayCount })
    )
    if (waitResult.status === 'replaced') {
      throw new DaemonEndpointOwnershipError(OWNERSHIP_CHANGED_ERROR)
    }
    // Retain the launch guard when endpoint/PID absence is still unconfirmed despite proven target exit.
    throw params.error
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
  killedRelayCount?: number
  endedRelayCount?: number
  options?: Pick<
    CleanupDaemonForProtocolOptions,
    'waitForProcessExit' | 'onShutdownAccepted' | 'onTargetStopped' | 'onLiveOwnerObserved'
  >
}): Promise<void> {
  const stopInfo = { killedRelayCount: params.killedRelayCount }
  if (!params.unackedShutdownVerified) {
    const waitResult = await exitWait.waitForShutdownExitOrTakeover(
      params.socketPath,
      params.pidPath,
      params.observedPid,
      params.target,
      DAEMON_SELF_SHUTDOWN_WAIT_MS,
      {
        waitForProcessExit: params.options?.waitForProcessExit,
        acceptUnlinkedAfterRetire: params.observedPid === process.pid
      }
    )
    notifyObservedLiveOwner(params.options, waitResult.observedLiveOwner)
    await new Promise<void>((resolve) => setImmediate(resolve))
    let targetExited =
      waitResult.targetExited ||
      exitWait.isTargetDaemonProcessExited(params.observedPid, params.target)
    if (waitResult.status !== 'exited') {
      if (params.shutdownAccepted && (targetExited || waitResult.status === 'replaced')) {
        // A acknowledged shutdown and released the endpoint to a successor; retire telemetry immediately.
        safeCallback(params.options?.onShutdownAccepted)
      }
      if (!targetExited && params.shutdownAccepted && waitResult.status === 'replaced') {
        targetExited = await exitWait.waitForTargetProcessExit(
          params.observedPid,
          params.target,
          DAEMON_SELF_SHUTDOWN_WAIT_MS
        )
      }
      if (targetExited) {
        safeCallback(() => params.options?.onTargetStopped?.(stopInfo))
      }
      if (waitResult.status === 'replaced') {
        throw new DaemonEndpointOwnershipError(OWNERSHIP_CHANGED_ERROR)
      }
      // Require endpoint shutdown before replacement; the old daemon may still be disposing terminals.
      throw new DaemonShutdownExitTimeoutError(params.endedRelayCount)
    }
  }
  if (params.shutdownAccepted) {
    safeCallback(params.options?.onShutdownAccepted)
  }
  safeCallback(() => params.options?.onTargetStopped?.(stopInfo))
}

export async function probePreConnectCleanupResult(params: {
  socketPath: string
  pidPath: string
  idleOnly: boolean
  idleErrorExitWaitMs: number
  expectedOwner?: number | DaemonEndpointIdentity
  expectedOwnerPid?: number
  observedPid?: number
  preProbeLegacyPid: { owner: { pid: number }; contents: string } | null
  options?: CleanupDaemonForProtocolOptions
}): Promise<spawnerTypes.OrphanedDaemonCleanupResult | null> {
  const probeOutcome = await probe.probeSocketConnect(params.socketPath)
  const target = typeof params.expectedOwner === 'object' ? params.expectedOwner : null
  if (params.idleOnly) {
    if (probe.endpointIsProvenDead(probeOutcome)) {
      const waitStatus = await exitWait.waitForDaemonEndpointAndProcessDeadStatus(
        params.socketPath,
        params.pidPath,
        params.observedPid,
        params.idleErrorExitWaitMs,
        {
          expectedOwner: target,
          onLiveOwner: (owner) => notifyObservedLiveOwner(params.options, owner)
        }
      )
      if (waitStatus === 'exited') {
        safeCallback(params.options?.onTargetStopped)
      }
      return toUnackedExitResult(waitStatus)
    }
    return probeOutcome !== 'connected' ? { cleaned: false, killedCount: 0 } : null
  }
  if (
    params.options?.waitForProcessExit &&
    params.expectedOwnerPid !== undefined &&
    probe.endpointIsProvenDead(probeOutcome)
  ) {
    const waitResult = await exitWait.waitForShutdownExitOrTakeover(
      params.socketPath,
      params.pidPath,
      params.observedPid,
      target,
      DAEMON_SELF_SHUTDOWN_WAIT_MS,
      {
        waitForProcessExit: true,
        targetConfirmedExited: params.options.targetConfirmedExited
      }
    )
    notifyObservedLiveOwner(params.options, waitResult.observedLiveOwner)
    const targetExited =
      waitResult.status === 'exited' ||
      waitResult.targetExited ||
      params.options.targetConfirmedExited === true ||
      exitWait.isTargetDaemonProcessExited(params.observedPid, target)
    if (targetExited && (waitResult.status === 'exited' || !params.options?.isCanceled?.())) {
      safeCallback(params.options?.onTargetStopped)
    }
    if (waitResult.status === 'exited') {
      return { cleaned: true, killedCount: 0 }
    }
    // A signal-live PID may be recycled: refusing here wedged Restart, so while the endpoint stays
    // proven dead the relaunch preflight re-proves the owner by identity instead.
    const { status } = waitResult
    return deferUnexitedOwnerToPreflight(status, params.socketPath, OWNERSHIP_CHANGED_ERROR)
  }
  if (probeOutcome === 'connected') {
    return null
  }
  if (!probe.endpointIsProvenDead(probeOutcome)) {
    const targetExited =
      params.expectedOwnerPid !== undefined &&
      (params.options?.targetConfirmedExited === true ||
        exitWait.isTargetDaemonProcessExited(params.observedPid, target))
    // A hung daemon may accept no connection, so let the full attempt decide.
    if (target && params.options?.ownedLaunchNonce === target.launchNonce && !targetExited) {
      return null
    }
    if (targetExited && !params.options?.isCanceled?.()) {
      safeCallback(params.options?.onTargetStopped)
    }
    throw new DaemonEndpointOwnershipError(
      'Daemon cleanup aborted: could not verify the terminal daemon endpoint'
    )
  }
  if (
    params.preProbeLegacyPid &&
    (params.expectedOwnerPid === undefined ||
      params.preProbeLegacyPid.owner.pid === params.expectedOwnerPid)
  ) {
    await claimAndUnlinkDaemonPidFile(
      params.pidPath,
      (contents) =>
        contents === params.preProbeLegacyPid!.contents && !params.options?.isCanceled?.()
    )
  }
  if (
    params.expectedOwnerPid !== undefined &&
    exitWait.isTargetDaemonProcessExited(
      params.observedPid,
      typeof params.expectedOwner === 'object' ? params.expectedOwner : null
    )
  ) {
    safeCallback(params.options?.onTargetStopped)
    return { cleaned: true, killedCount: 0 }
  }
  return { cleaned: false, killedCount: 0 }
}

export const toUnackedExitResult = (
  waitStatus: 'exited' | 'replaced' | 'timeout',
  exitedOutcome?: 'retired'
): spawnerTypes.OrphanedDaemonCleanupResult =>
  waitStatus === 'exited'
    ? { cleaned: true, killedCount: 0, ...(exitedOutcome ? { idleOutcome: exitedOutcome } : {}) }
    : {
        cleaned: false,
        killedCount: 0,
        ...(waitStatus === 'replaced' ? { idleOutcome: 'replaced' as const } : {})
      }

const IDLE_DISCONNECT_CODES = new Set(['ENOENT', 'ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'EOF'])

export function isIdleCleanupDisconnectError(error: unknown): boolean {
  if (
    error instanceof DaemonEndpointOwnershipError ||
    error instanceof errors.DaemonRequestTimeoutError
  ) {
    return false
  }
  if (error instanceof errors.DaemonConnectionLostError) {
    return true
  }
  const code = readDaemonConnectionErrorCode(error)
  if (code) {
    return (
      code === 'daemon_unavailable' ||
      code === 'closed_before_hello' ||
      code === 'control_socket_closed'
    )
  }
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string' &&
    IDLE_DISCONNECT_CODES.has(error.code)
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
