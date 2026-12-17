import { readFile } from 'node:fs/promises'
import {
  sameEndpointIdentity,
  type DaemonPidOwner
} from '../endpoint/identity/daemon-endpoint-incarnation'
import { parseDaemonPidFile } from '../endpoint/identity/daemon-pid-file-parse'
import {
  hasErrorCode,
  inspectProcessLiveness
} from '../endpoint/identity/daemon-process-inspection'
import {
  endpointIsProvenDead,
  probeSocketConnect
} from '../endpoint/publication/daemon-endpoint-probe'
import { getDaemonExitClassification } from './daemon-exit-record'
import { claimAndUnlinkDaemonPidFile } from './daemon-pid-cleanup'

export async function isDaemonProcessConfirmedExited(
  pidPath: string,
  knownPid?: number,
  options?: { acceptUnlinkedAfterRetire?: boolean }
): Promise<boolean> {
  if (
    !options?.acceptUnlinkedAfterRetire &&
    knownPid !== undefined &&
    inspectProcessLiveness(knownPid).status !== 'exited'
  ) {
    return false
  }
  // Always inspect pidPath too so a concurrent fresh replacement daemon's live PID is never treated as exited,
  // and fenced-unlink any leftover exited record so publishDaemonPidFile (flag: 'wx') cannot hit EEXIST.
  try {
    const parsed = parseDaemonPidFile(await readFile(pidPath, 'utf8'))
    if (!parsed) {
      return false
    }
    if (inspectProcessLiveness(parsed.pid).status !== 'exited') {
      return false
    }
    return await claimAndUnlinkDaemonPidFile(pidPath, (contents) => {
      const claimed = parseDaemonPidFile(contents)
      return (
        claimed?.pid === parsed.pid &&
        claimed.launchNonce === parsed.launchNonce &&
        inspectProcessLiveness(claimed.pid).status === 'exited'
      )
    })
  } catch (error) {
    // Orderly daemon retirement unlinks pidPath (ENOENT) on exit.
    return hasErrorCode(error, 'ENOENT')
  }
}

async function isDifferentLiveOwnerInPidFile(
  pidPath: string,
  knownPid: number | undefined
): Promise<boolean> {
  if (knownPid === undefined) {
    return false
  }
  try {
    const parsed = parseDaemonPidFile(await readFile(pidPath, 'utf8'))
    return (
      parsed !== null &&
      parsed.pid !== knownPid &&
      inspectProcessLiveness(parsed.pid).status !== 'exited'
    )
  } catch {
    return false
  }
}

export type DaemonEndpointExitWaitStatus = 'exited' | 'replaced' | 'timeout'

export async function waitForDaemonEndpointAndProcessDeadStatus(
  socketPath: string,
  pidPath: string,
  knownPid: number | undefined,
  timeoutMs: number,
  options?: { acceptUnlinkedAfterRetire?: boolean; listenerDrainMs?: number }
): Promise<DaemonEndpointExitWaitStatus> {
  const startMs = performance.now()
  const deadlineMs = startMs + timeoutMs
  const listenerDrainDeadlineMs =
    knownPid !== undefined && options?.listenerDrainMs && options.listenerDrainMs > 0
      ? startMs + Math.min(timeoutMs, options.listenerDrainMs)
      : startMs
  let connectedChecks = 0
  while (performance.now() < deadlineMs) {
    const outcome = await probeSocketConnect(socketPath)
    if (endpointIsProvenDead(outcome)) {
      connectedChecks = 0
      if (await isDaemonProcessConfirmedExited(pidPath, knownPid, options)) {
        return 'exited'
      }
      if (await isDifferentLiveOwnerInPidFile(pidPath, knownPid)) {
        return 'replaced'
      }
    } else if (outcome === 'connected') {
      if (await isDifferentLiveOwnerInPidFile(pidPath, knownPid)) {
        return 'replaced'
      }
      if (performance.now() >= listenerDrainDeadlineMs) {
        connectedChecks += 1
        if (connectedChecks >= 2) {
          return 'timeout'
        }
      }
    } else {
      connectedChecks = 0
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  if (await isDifferentLiveOwnerInPidFile(pidPath, knownPid)) {
    return 'replaced'
  }
  return endpointIsProvenDead(await probeSocketConnect(socketPath)) &&
    (await isDaemonProcessConfirmedExited(pidPath, knownPid, options))
    ? 'exited'
    : 'timeout'
}

export async function waitForDaemonEndpointAndProcessDead(
  socketPath: string,
  pidPath: string,
  knownPid: number | undefined,
  timeoutMs: number,
  options?: { acceptUnlinkedAfterRetire?: boolean; listenerDrainMs?: number }
): Promise<boolean> {
  return (
    (await waitForDaemonEndpointAndProcessDeadStatus(
      socketPath,
      pidPath,
      knownPid,
      timeoutMs,
      options
    )) === 'exited'
  )
}

export type ShutdownExitWaitResult = {
  status: DaemonEndpointExitWaitStatus
  targetExited: boolean
}

export function isTargetDaemonProcessExited(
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
  let parsed: ReturnType<typeof parseDaemonPidFile> = null
  try {
    parsed = parseDaemonPidFile(await readFile(pidPath, 'utf8'))
  } catch {
    return false
  }
  if (!parsed || !Number.isSafeInteger(parsed.pid) || parsed.pid <= 0) {
    return false
  }
  if (inspectProcessLiveness(parsed.pid).status === 'exited') {
    return false
  }
  if (target) {
    // A bare legacy record for the same PID without metadata does not prove a different owner.
    if (parsed.pid === target.pid && parsed.startedAtMs === null && !parsed.launchNonce) {
      return false
    }
    return !sameEndpointIdentity(target, parsed)
  }
  return observedPid !== undefined && parsed.pid !== observedPid
}

export async function waitForTargetProcessExit(
  observedPid: number | undefined,
  target: DaemonPidOwner | null | undefined,
  timeoutMs: number
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (isTargetDaemonProcessExited(observedPid, target)) {
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  await new Promise<void>((resolve) => setImmediate(resolve))
  return isTargetDaemonProcessExited(observedPid, target)
}

/** Wait for a targeted non-idle daemon to release its endpoint, separating process exit proof from ownership change. */
export async function waitForShutdownExitOrTakeover(
  socketPath: string,
  pidPath: string,
  observedPid: number | undefined,
  target: DaemonPidOwner | null | undefined,
  timeoutMs: number,
  options?: {
    waitForProcessExit?: boolean
    acceptUnlinkedAfterRetire?: boolean
    targetConfirmedExited?: boolean
  }
): Promise<ShutdownExitWaitResult> {
  const isTargetExited = (): boolean =>
    options?.targetConfirmedExited === true || isTargetDaemonProcessExited(observedPid, target)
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
    if (await hasDifferentLiveOwnerInPidFile(pidPath, observedPid, target)) {
      return { status: 'replaced', targetExited: isTargetExited() }
    }
    if (
      isTargetExited() &&
      (await isDaemonProcessConfirmedExited(pidPath, undefined, {
        acceptUnlinkedAfterRetire: true
      }))
    ) {
      // Honor matching watched exit or prior exact-exit proof even if observedPid was reused by an unrelated process.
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
      if (isTargetExited()) {
        // Re-probe after confirming exit so an incumbent that accepted the first probe then exited is not mistaken for takeover.
        const recheck = await probeSocketConnect(socketPath)
        if (endpointIsProvenDead(recheck)) {
          return checkDeadEndpoint()
        }
        return recheck === 'connected' ? { status: 'replaced', targetExited: true } : null
      }
      if (await hasDifferentLiveOwnerInPidFile(pidPath, observedPid, target)) {
        return {
          status: 'replaced',
          targetExited: isTargetExited()
        }
      }
    }
    return null
  }
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const result = await checkOnce()
    if (result) {
      return result
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return (
    (await checkOnce()) ?? {
      status: 'timeout',
      targetExited: isTargetExited()
    }
  )
}

export async function confirmHandoverIncumbentExited(params: {
  socketPath: string
  pidPath: string
  incumbentPid?: number
  timeoutMs: number
  onExited?: () => void
}): Promise<boolean> {
  const exited = await waitForDaemonEndpointAndProcessDead(
    params.socketPath,
    params.pidPath,
    params.incumbentPid,
    params.timeoutMs
  )
  if (exited) {
    params.onExited?.()
    console.warn('[daemon] Skipping live handover: incumbent daemon already exited')
  }
  return exited
}
