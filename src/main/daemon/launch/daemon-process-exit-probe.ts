import { readFile } from 'node:fs/promises'
import * as incarnation from '../endpoint/identity/daemon-endpoint-incarnation'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import { parseDaemonPidFile } from '../endpoint/identity/daemon-pid-file-parse'
import * as procInspect from '../endpoint/identity/daemon-process-inspection'
import { getDaemonExitClassification } from './daemon-exit-record'

export function isTargetDaemonProcessExited(
  observedPid: number | undefined,
  target?: incarnation.DaemonPidOwner | null
): boolean {
  if (observedPid === undefined) {
    return false
  }
  if (
    getDaemonExitClassification({
      pid: observedPid,
      launchNonce: target?.launchNonce ?? null,
      startedAtMs: target?.startedAtMs ?? null
    }) !== 'unknown'
  ) {
    return true
  }
  return (
    observedPid !== process.pid &&
    procInspect.inspectProcessLiveness(observedPid).status === 'exited'
  )
}

export function isDifferentLiveOwner(
  parsed: incarnation.DaemonPidOwner,
  observedPid: number | undefined,
  target?: incarnation.DaemonPidOwner | null
): boolean {
  if (!target) {
    return observedPid !== undefined && parsed.pid !== observedPid
  }
  // A bare legacy record for the same PID without metadata does not prove a different owner.
  return (
    !(parsed.pid === target.pid && parsed.startedAtMs === null && !parsed.launchNonce) &&
    !incarnation.sameEndpointIdentity(target, parsed)
  )
}

export async function readDifferentLiveOwnerInPidFile(
  pidPath: string,
  observedPid: number | undefined,
  target?: incarnation.DaemonPidOwner | null,
  onKnownPidExited?: () => void
): Promise<incarnation.DaemonPidOwner | null> {
  try {
    const parsed = parseDaemonPidFile(await readFile(pidPath, 'utf8'))
    if (!parsed || !Number.isSafeInteger(parsed.pid) || parsed.pid <= 0) {
      return null
    }
    if (procInspect.inspectProcessLiveness(parsed.pid).status === 'exited') {
      if (observedPid !== undefined && parsed.pid === observedPid) {
        onKnownPidExited?.()
      }
      return null
    }
    return isDifferentLiveOwner(parsed, observedPid, target) ? parsed : null
  } catch {
    return null
  }
}

export async function waitForTargetProcessExit(
  observedPid: number | undefined,
  target: incarnation.DaemonPidOwner | null | undefined,
  timeoutMs: number
): Promise<boolean> {
  let exited = isTargetDaemonProcessExited(observedPid, target)
  const deadline = Date.now() + timeoutMs
  while (!exited && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50))
    exited = isTargetDaemonProcessExited(observedPid, target)
  }
  if (!exited) {
    await new Promise<void>((resolve) => setImmediate(resolve))
    exited = isTargetDaemonProcessExited(observedPid, target)
  }
  return exited
}

const HANDOVER_RETIRE_EXIT_WAIT_MS = 2_000

export type RetiredHandoverTarget =
  | Pick<DaemonEndpointIdentity, 'pid' | 'startedAtMs' | 'launchNonce'>
  | number
  | null
  | undefined

/** Wait briefly for a retired external daemon to leave the process table before launch liveness probes run. */
export async function waitForRetiredHandoverProcessExit(
  target: RetiredHandoverTarget,
  timeoutMs = HANDOVER_RETIRE_EXIT_WAIT_MS
): Promise<boolean> {
  const pid = typeof target === 'number' ? target : target?.pid
  if (pid === undefined || !Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) {
    return false
  }
  const owner =
    typeof target === 'number' || !target
      ? null
      : { pid: target.pid, startedAtMs: target.startedAtMs, launchNonce: target.launchNonce }
  return waitForTargetProcessExit(pid, owner, timeoutMs)
}
