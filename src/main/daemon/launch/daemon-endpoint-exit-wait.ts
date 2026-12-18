import { readFile } from 'node:fs/promises'
import * as incarnation from '../endpoint/identity/daemon-endpoint-incarnation'
import { parseDaemonPidFile } from '../endpoint/identity/daemon-pid-file-parse'
import * as procInspect from '../endpoint/identity/daemon-process-inspection'
import * as endpointProbe from '../endpoint/publication/daemon-endpoint-probe'
import { getDaemonExitClassification } from './daemon-exit-record'
import { claimAndUnlinkDaemonPidFile } from './daemon-pid-cleanup'

export async function isDaemonProcessConfirmedExited(
  pidPath: string,
  knownPid?: number,
  options?: {
    acceptUnlinkedAfterRetire?: boolean
    onLiveOwner?: (owner: incarnation.DaemonPidOwner) => void
  }
): Promise<boolean> {
  if (
    !options?.acceptUnlinkedAfterRetire &&
    knownPid !== undefined &&
    procInspect.inspectProcessLiveness(knownPid).status !== 'exited'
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
    if (procInspect.inspectProcessLiveness(parsed.pid).status !== 'exited') {
      options?.onLiveOwner?.(parsed)
      return false
    }
    return await claimAndUnlinkDaemonPidFile(pidPath, (contents) => {
      const claimed = parseDaemonPidFile(contents)
      return (
        claimed?.pid === parsed.pid &&
        claimed.launchNonce === parsed.launchNonce &&
        procInspect.inspectProcessLiveness(claimed.pid).status === 'exited'
      )
    })
  } catch (error) {
    // Orderly daemon retirement unlinks pidPath (ENOENT) on exit.
    return procInspect.hasErrorCode(error, 'ENOENT')
  }
}

export type DaemonEndpointExitWaitStatus = 'exited' | 'replaced' | 'timeout'

export async function waitForDaemonEndpointAndProcessDeadStatus(
  socketPath: string,
  pidPath: string,
  knownPid: number | undefined,
  timeoutMs: number,
  options?: {
    acceptUnlinkedAfterRetire?: boolean
    listenerDrainMs?: number
    onLiveOwner?: (owner: incarnation.DaemonPidOwner) => void
  }
): Promise<DaemonEndpointExitWaitStatus> {
  const startMs = performance.now()
  const deadlineMs = startMs + timeoutMs
  const listenerDrainDeadlineMs =
    knownPid !== undefined && options?.listenerDrainMs && options.listenerDrainMs > 0
      ? startMs + Math.min(timeoutMs, options.listenerDrainMs)
      : startMs
  const checkReplaced = async (): Promise<boolean> => {
    const liveOther = await readDifferentLiveOwnerInPidFile(pidPath, knownPid)
    if (liveOther) {
      options?.onLiveOwner?.(liveOther)
      return true
    }
    return false
  }
  const checkDead = async (): Promise<'exited' | 'replaced' | null> => {
    if (await checkReplaced()) {
      return 'replaced'
    }
    let liveFromConfirm: incarnation.DaemonPidOwner | null = null
    const onLiveOwner = (o: incarnation.DaemonPidOwner): void => {
      if (knownPid === undefined || o.pid !== knownPid) {
        liveFromConfirm = o
      }
    }
    if (await isDaemonProcessConfirmedExited(pidPath, knownPid, { ...options, onLiveOwner })) {
      return 'exited'
    }
    if (liveFromConfirm) {
      options?.onLiveOwner?.(liveFromConfirm)
      return 'replaced'
    }
    return null
  }
  let connectedChecks = 0
  while (performance.now() < deadlineMs) {
    const outcome = await endpointProbe.probeSocketConnect(socketPath)
    if (endpointProbe.endpointIsProvenDead(outcome)) {
      connectedChecks = 0
      const dead = await checkDead()
      if (dead) {
        return dead
      }
    } else if (outcome === 'connected') {
      if (await checkReplaced()) {
        return 'replaced'
      }
      if (performance.now() >= listenerDrainDeadlineMs && ++connectedChecks >= 2) {
        return 'timeout'
      }
    } else {
      connectedChecks = 0
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  if (await checkReplaced()) {
    return 'replaced'
  }
  return endpointProbe.endpointIsProvenDead(await endpointProbe.probeSocketConnect(socketPath))
    ? ((await checkDead()) ?? 'timeout')
    : 'timeout'
}

export const waitForDaemonEndpointAndProcessDead = async (
  ...args: Parameters<typeof waitForDaemonEndpointAndProcessDeadStatus>
): Promise<boolean> => (await waitForDaemonEndpointAndProcessDeadStatus(...args)) === 'exited'

export type ShutdownExitWaitResult = {
  status: DaemonEndpointExitWaitStatus
  targetExited: boolean
  observedLiveOwner?: incarnation.DaemonPidOwner
}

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

function isDifferentLiveOwner(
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

async function readDifferentLiveOwnerInPidFile(
  pidPath: string,
  observedPid: number | undefined,
  target?: incarnation.DaemonPidOwner | null
): Promise<incarnation.DaemonPidOwner | null> {
  try {
    const parsed = parseDaemonPidFile(await readFile(pidPath, 'utf8'))
    if (
      !parsed ||
      !Number.isSafeInteger(parsed.pid) ||
      parsed.pid <= 0 ||
      procInspect.inspectProcessLiveness(parsed.pid).status === 'exited'
    ) {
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
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline && !isTargetDaemonProcessExited(observedPid, target)) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  if (!isTargetDaemonProcessExited(observedPid, target)) {
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  return isTargetDaemonProcessExited(observedPid, target)
}

/** Wait for a targeted non-idle daemon to release its endpoint, separating process exit proof from ownership change. */
export async function waitForShutdownExitOrTakeover(
  socketPath: string,
  pidPath: string,
  observedPid: number | undefined,
  target: incarnation.DaemonPidOwner | null | undefined,
  timeoutMs: number,
  options?: {
    waitForProcessExit?: boolean
    acceptUnlinkedAfterRetire?: boolean
    targetConfirmedExited?: boolean
  }
): Promise<ShutdownExitWaitResult> {
  const isTargetExited = (): boolean =>
    options?.targetConfirmedExited === true || isTargetDaemonProcessExited(observedPid, target)
  const replaced = (
    owner?: incarnation.DaemonPidOwner | null,
    exited = isTargetExited()
  ): ShutdownExitWaitResult => ({
    status: 'replaced',
    targetExited: exited,
    ...(owner ? { observedLiveOwner: owner } : {})
  })
  const checkDeadEndpoint = async (): Promise<ShutdownExitWaitResult | null> => {
    if (!options?.waitForProcessExit) {
      return { status: 'exited', targetExited: true }
    }
    const liveOther = await readDifferentLiveOwnerInPidFile(pidPath, observedPid, target)
    if (liveOther) {
      return replaced(liveOther)
    }
    let liveFromConfirm: incarnation.DaemonPidOwner | null = null
    const onLiveOwner = (owner: incarnation.DaemonPidOwner): void => {
      if (isDifferentLiveOwner(owner, observedPid, target)) {
        liveFromConfirm = owner
      }
    }
    const confirmOpts = {
      acceptUnlinkedAfterRetire: options.acceptUnlinkedAfterRetire,
      onLiveOwner
    }
    if (await isDaemonProcessConfirmedExited(pidPath, observedPid, confirmOpts)) {
      return { status: 'exited', targetExited: true }
    }
    if (
      !liveFromConfirm &&
      isTargetExited() &&
      (await isDaemonProcessConfirmedExited(pidPath, undefined, {
        acceptUnlinkedAfterRetire: true,
        onLiveOwner
      }))
    ) {
      // Honor matching watched exit or prior exact-exit proof even if observedPid was reused by an unrelated process.
      return { status: 'exited', targetExited: true }
    }
    return liveFromConfirm ? replaced(liveFromConfirm) : null
  }
  const checkOnce = async (): Promise<ShutdownExitWaitResult | null> => {
    const outcome = await endpointProbe.probeSocketConnect(socketPath)
    if (endpointProbe.endpointIsProvenDead(outcome)) {
      return checkDeadEndpoint()
    }
    if (outcome === 'connected') {
      if (isTargetExited()) {
        // Re-probe after confirming exit so an incumbent that accepted the first probe then exited is not mistaken for takeover.
        const recheck = await endpointProbe.probeSocketConnect(socketPath)
        if (endpointProbe.endpointIsProvenDead(recheck)) {
          return checkDeadEndpoint()
        }
        return recheck === 'connected'
          ? replaced(await readDifferentLiveOwnerInPidFile(pidPath, observedPid, target), true)
          : null
      }
      const liveOther = await readDifferentLiveOwnerInPidFile(pidPath, observedPid, target)
      if (liveOther) {
        return replaced(liveOther)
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
  const { socketPath, pidPath, incumbentPid, timeoutMs, onExited } = params
  if (!(await waitForDaemonEndpointAndProcessDead(socketPath, pidPath, incumbentPid, timeoutMs))) {
    return false
  }
  onExited?.()
  console.warn('[daemon] Skipping live handover: incumbent daemon already exited')
  return true
}
