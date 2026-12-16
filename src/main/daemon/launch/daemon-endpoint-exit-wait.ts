import { constants as fsConstants } from 'node:fs'
import { copyFile, readFile, rename, stat, unlink } from 'node:fs/promises'
import { parseDaemonPidFile } from '../endpoint/identity/daemon-pid-file-parse'
import {
  hasErrorCode,
  inspectProcessLiveness
} from '../endpoint/identity/daemon-process-inspection'
import {
  endpointIsProvenDead,
  probeSocketConnect
} from '../endpoint/publication/daemon-endpoint-probe'
import { getDaemonArtifactHoldClaimPath } from './daemon-spawner'

async function reclaimExitedDaemonPidFile(
  pidPath: string,
  expectedPid: number,
  expectedLaunchNonce: string | null
): Promise<boolean> {
  const claimedPath = getDaemonArtifactHoldClaimPath(pidPath)
  try {
    await rename(pidPath, claimedPath)
  } catch (error) {
    return hasErrorCode(error, 'ENOENT')
  }
  try {
    const parsed = parseDaemonPidFile(await readFile(claimedPath, 'utf8'))
    const matchesOwner =
      parsed !== null &&
      parsed.pid === expectedPid &&
      parsed.launchNonce === expectedLaunchNonce &&
      inspectProcessLiveness(parsed.pid).status === 'exited'
    if (matchesOwner) {
      await unlink(claimedPath).catch(() => {})
      return true
    }
  } catch {
    // Preserve ownership evidence when validation fails.
  }
  try {
    await copyFile(claimedPath, pidPath, fsConstants.COPYFILE_EXCL)
    await unlink(claimedPath).catch(() => {})
  } catch (error) {
    if (hasErrorCode(error, 'EEXIST')) {
      const canonicalExists = await stat(pidPath).then(
        () => true,
        () => false
      )
      if (canonicalExists) {
        await unlink(claimedPath).catch(() => {})
      }
    }
  }
  return false
}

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
    return await reclaimExitedDaemonPidFile(pidPath, parsed.pid, parsed.launchNonce)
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
