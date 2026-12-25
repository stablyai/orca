import { readFile } from 'node:fs/promises'
import type * as incarnation from '../endpoint/identity/daemon-endpoint-incarnation'
import { parseDaemonPidFile } from '../endpoint/identity/daemon-pid-file-parse'
import * as procInspect from '../endpoint/identity/daemon-process-inspection'
import * as endpointProbe from '../endpoint/publication/daemon-endpoint-probe'
import { claimAndUnlinkDaemonPidFile } from './daemon-pid-cleanup'
import {
  isDifferentLiveOwner,
  isTargetDaemonProcessExited,
  readDifferentLiveOwnerInPidFile,
  waitForTargetProcessExit
} from './daemon-process-exit-probe'
import { isFileMissing } from '../../../shared/errors/errno-code'
export { isTargetDaemonProcessExited, waitForTargetProcessExit }

export async function isDaemonProcessConfirmedExited(
  pidPath: string,
  knownPid?: number,
  options?: {
    acceptUnlinkedAfterRetire?: boolean
    onLiveOwner?: (owner: incarnation.DaemonPidOwner) => void
    onKnownPidExited?: () => void
  }
): Promise<boolean> {
  if (!options?.acceptUnlinkedAfterRetire && knownPid !== undefined) {
    if (procInspect.inspectProcessLiveness(knownPid).status !== 'exited') {
      return false
    }
    options?.onKnownPidExited?.()
  }
  // Always inspect pidPath too so a concurrent fresh replacement daemon's live PID is never treated as exited,
  // and fenced-unlink any leftover exited record so publishDaemonPidFile (flag: 'wx') cannot hit EEXIST.
  try {
    const parsed = parseDaemonPidFile(await readFile(pidPath, 'utf8'))
    if (!parsed || !Number.isSafeInteger(parsed.pid) || parsed.pid <= 0) {
      return false
    }
    if (procInspect.inspectProcessLiveness(parsed.pid).status !== 'exited') {
      options?.onLiveOwner?.(parsed)
      return false
    }
    if (knownPid !== undefined && parsed.pid === knownPid) {
      options?.onKnownPidExited?.()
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
    return isFileMissing(error)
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
    expectedOwner?: incarnation.DaemonPidOwner | null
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
    const liveOther = await readDifferentLiveOwnerInPidFile(
      pidPath,
      knownPid,
      options?.expectedOwner
    )
    if (!liveOther) {
      return false
    }
    options?.onLiveOwner?.(liveOther)
    return true
  }
  const checkDead = async (): Promise<'exited' | 'replaced' | null> => {
    const confirmed = await confirmPidDeadOrReplaced(
      pidPath,
      knownPid,
      options?.expectedOwner,
      options?.acceptUnlinkedAfterRetire,
      knownPid === undefined && !options?.expectedOwner
    )
    if (confirmed.status === 'replaced' && confirmed.owner) {
      options?.onLiveOwner?.(confirmed.owner)
    }
    return confirmed.status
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

async function confirmPidDeadOrReplaced(
  pidPath: string,
  knownPid: number | undefined,
  target: incarnation.DaemonPidOwner | null | undefined,
  acceptUnlinkedAfterRetire?: boolean,
  anyLiveIsReplaced = false,
  onKnownPidExited?: () => void
): Promise<{ status: 'exited' | 'replaced' | null; owner?: incarnation.DaemonPidOwner }> {
  const liveOther = await readDifferentLiveOwnerInPidFile(
    pidPath,
    knownPid,
    target,
    onKnownPidExited
  )
  if (liveOther) {
    return { status: 'replaced', owner: liveOther }
  }
  let liveFromConfirm: incarnation.DaemonPidOwner | undefined
  const onLiveOwner = (o: incarnation.DaemonPidOwner): void => {
    if (anyLiveIsReplaced || isDifferentLiveOwner(o, knownPid, target)) {
      liveFromConfirm = o
    }
  }
  if (
    await isDaemonProcessConfirmedExited(pidPath, knownPid, {
      acceptUnlinkedAfterRetire,
      onLiveOwner,
      onKnownPidExited
    })
  ) {
    return { status: 'exited' }
  }
  return liveFromConfirm ? { status: 'replaced', owner: liveFromConfirm } : { status: null }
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
  let targetExitedConfirmed = options?.targetConfirmedExited === true
  const isTargetExited = (): boolean => {
    if (targetExitedConfirmed) {
      return true
    }
    if (isTargetDaemonProcessExited(observedPid, target)) {
      targetExitedConfirmed = true
      return true
    }
    return false
  }
  const replaced = (
    owner?: incarnation.DaemonPidOwner | null,
    exited = isTargetExited()
  ): ShutdownExitWaitResult => ({
    status: 'replaced',
    targetExited: exited,
    ...(owner ? { observedLiveOwner: owner } : {})
  })
  const markTargetExited = (): void => {
    targetExitedConfirmed = true
  }
  const checkDeadEndpoint = async (): Promise<ShutdownExitWaitResult | null> => {
    if (!options?.waitForProcessExit) {
      return { status: 'exited', targetExited: true }
    }
    const first = await confirmPidDeadOrReplaced(
      pidPath,
      observedPid,
      target,
      options.acceptUnlinkedAfterRetire,
      false,
      markTargetExited
    )
    if (first.status === 'exited') {
      return { status: 'exited', targetExited: true }
    }
    if (first.status === 'replaced') {
      return replaced(first.owner)
    }
    if (isTargetExited()) {
      // Honor matching watched exit or prior exact-exit proof even if observedPid was reused by an unrelated process.
      const second = await confirmPidDeadOrReplaced(pidPath, undefined, target, true)
      if (second.status === 'exited') {
        return { status: 'exited', targetExited: true }
      }
      if (second.status === 'replaced') {
        return replaced(second.owner, true)
      }
    }
    return null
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
      const liveOther = await readDifferentLiveOwnerInPidFile(
        pidPath,
        observedPid,
        target,
        markTargetExited
      )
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
  return (await checkOnce()) ?? { status: 'timeout', targetExited: isTargetExited() }
}

export async function confirmHandoverIncumbentExited(p: {
  socketPath: string
  pidPath: string
  incumbentPid?: number
  timeoutMs: number
  onExited?: () => void
}): Promise<boolean> {
  if (
    !(await waitForDaemonEndpointAndProcessDead(
      p.socketPath,
      p.pidPath,
      p.incumbentPid,
      p.timeoutMs
    ))
  ) {
    return false
  }
  p.onExited?.()
  console.warn('[daemon] Skipping live handover: incumbent daemon already exited')
  return true
}
