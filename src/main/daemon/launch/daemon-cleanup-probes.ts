import { readFile } from 'node:fs/promises'
import { parseDaemonPidFile } from '../endpoint/identity/daemon-pid-file-parse'
import { DaemonEndpointOwnershipError } from './daemon-endpoint-adoption'
import {
  isTargetDaemonProcessExited,
  waitForShutdownExitOrTakeover,
  waitForTargetProcessExit
} from './daemon-endpoint-exit-wait'
import { getDaemonExitClassification, takeLastDaemonExit } from './daemon-exit-record'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import {
  DAEMON_UNAVAILABLE_RECONNECT_MESSAGE,
  DaemonConnectionLostError,
  DaemonProtocolError,
  DaemonRequestTimeoutError
} from '../protocol/daemon-errors'

import type {
  CleanupDaemonForProtocolOptions,
  OrphanedDaemonCleanupResult
} from './daemon-spawner-types'

export type { CleanupDaemonForProtocolOptions }

export const DAEMON_SELF_SHUTDOWN_WAIT_MS = 5_000
const LOST_REPLY_TAKEOVER_EXIT_WAIT_MS = 1_500
const OWNERSHIP_CHANGED_ERROR =
  'Daemon cleanup aborted: the endpoint is owned by a different daemon than expected'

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
    DAEMON_SELF_SHUTDOWN_WAIT_MS,
    { waitForProcessExit: true }
  )
  // Let any already-reaped local child 'exit' callback fire before refreshing exit proof and classification.
  await new Promise<void>((resolve) => setImmediate(resolve))
  let targetExited =
    waitResult.targetExited || isTargetDaemonProcessExited(params.observedPid, params.target)
  if (!targetExited && waitResult.status === 'replaced') {
    // On lost-reply takeover, A may still be draining after unlinking its endpoint; wait boundedly for exit proof.
    targetExited = await waitForTargetProcessExit(
      params.observedPid,
      params.target,
      LOST_REPLY_TAKEOVER_EXIT_WAIT_MS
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
    safeCallback(params.options?.onTargetStopped)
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
      DAEMON_SELF_SHUTDOWN_WAIT_MS,
      {
        waitForProcessExit: params.options?.waitForProcessExit,
        acceptUnlinkedAfterRetire: params.observedPid === process.pid
      }
    )
    await new Promise<void>((resolve) => setImmediate(resolve))
    let targetExited =
      waitResult.targetExited || isTargetDaemonProcessExited(params.observedPid, params.target)
    if (waitResult.status !== 'exited') {
      if (params.shutdownAccepted && (targetExited || waitResult.status === 'replaced')) {
        // A acknowledged shutdown and released the endpoint to a successor; retire it immediately.
        safeCallback(params.options?.onShutdownAccepted)
      }
      if (!targetExited && params.shutdownAccepted && waitResult.status === 'replaced') {
        targetExited = await waitForTargetProcessExit(
          params.observedPid,
          params.target,
          DAEMON_SELF_SHUTDOWN_WAIT_MS
        )
      }
      if (targetExited) {
        safeCallback(params.options?.onTargetStopped)
      }
      if (waitResult.status === 'replaced') {
        throw new DaemonEndpointOwnershipError(OWNERSHIP_CHANGED_ERROR)
      }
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
