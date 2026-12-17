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
  const waitStatus = await waitForShutdownExitOrTakeover(
    params.socketPath,
    params.pidPath,
    params.observedPid,
    params.target,
    { waitForProcessExit: true }
  )
  if (waitStatus === 'timeout') {
    throw params.error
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
  if (waitStatus === 'replaced') {
    if (shutdownAccepted) {
      params.options?.onShutdownAccepted?.()
    }
    params.options?.onTargetStopped?.()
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
    const waitStatus = await waitForShutdownExitOrTakeover(
      params.socketPath,
      params.pidPath,
      params.observedPid,
      params.target,
      {
        waitForProcessExit: params.options?.waitForProcessExit,
        acceptUnlinkedAfterRetire: params.observedPid === process.pid
      }
    )
    if (waitStatus === 'replaced') {
      if (params.shutdownAccepted) {
        params.options?.onShutdownAccepted?.()
      }
      params.options?.onTargetStopped?.()
      throw new DaemonEndpointOwnershipError(
        'Daemon cleanup aborted: the endpoint is owned by a different daemon than expected'
      )
    }
    if (waitStatus !== 'exited') {
      // Require endpoint shutdown before replacement; the old daemon may still be disposing terminals.
      throw new Error('Timed out waiting for daemon self-shutdown')
    }
  }
  if (params.shutdownAccepted) {
    params.options?.onShutdownAccepted?.()
  }
  params.options?.onTargetStopped?.()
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

export async function hasTargetDaemonExited(
  pidPath: string,
  observedPid: number | undefined,
  target?: DaemonPidOwner | null
): Promise<boolean> {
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
  if (
    observedPid !== undefined &&
    observedPid !== process.pid &&
    inspectProcessLiveness(observedPid).status === 'exited'
  ) {
    return true
  }
  const current = await readPidRecord(pidPath)
  if (!current) {
    return false
  }
  if (target) {
    return !sameEndpointIdentity(target, current.owner)
  }
  return observedPid !== undefined && current.owner.pid !== observedPid
}

/** Wait for a targeted non-idle daemon to release its endpoint, distinguishing replacement takeover from live hang. */
export async function waitForShutdownExitOrTakeover(
  socketPath: string,
  pidPath: string,
  observedPid: number | undefined,
  target: DaemonPidOwner | null | undefined,
  options?: { waitForProcessExit?: boolean; acceptUnlinkedAfterRetire?: boolean }
): Promise<DaemonEndpointExitWaitStatus> {
  const checkOnce = async (): Promise<DaemonEndpointExitWaitStatus | null> => {
    const outcome = await probeSocketConnect(socketPath)
    if (endpointIsProvenDead(outcome)) {
      if (!options?.waitForProcessExit) {
        return 'exited'
      }
      if (
        await isDaemonProcessConfirmedExited(pidPath, observedPid, {
          acceptUnlinkedAfterRetire: options.acceptUnlinkedAfterRetire
        })
      ) {
        return 'exited'
      }
      if (await hasTargetDaemonExited(pidPath, observedPid, target)) {
        const current = await readPidRecord(pidPath)
        if (current && inspectProcessLiveness(current.owner.pid).status !== 'exited') {
          return 'replaced'
        }
      }
      return null
    }
    if (outcome === 'connected' && (await hasTargetDaemonExited(pidPath, observedPid, target))) {
      return 'replaced'
    }
    return null
  }
  const deadline = Date.now() + DAEMON_SELF_SHUTDOWN_WAIT_MS
  while (Date.now() < deadline) {
    const status = await checkOnce()
    if (status) {
      return status
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return (await checkOnce()) ?? 'timeout'
}

export async function waitForDaemonEndpointExit(socketPath: string): Promise<boolean> {
  const deadline = Date.now() + DAEMON_SELF_SHUTDOWN_WAIT_MS
  while (Date.now() < deadline) {
    if (endpointIsProvenDead(await probeSocketConnect(socketPath))) {
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return endpointIsProvenDead(await probeSocketConnect(socketPath))
}
