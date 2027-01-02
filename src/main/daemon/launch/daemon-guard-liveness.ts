import { readFile } from 'node:fs/promises'
import {
  sameEndpointIdentity,
  type DaemonPidOwner
} from '../endpoint/identity/daemon-endpoint-incarnation'
import * as incarnationEvidence from '../endpoint/identity/daemon-incarnation-evidence'
import { readProcessCommandLine } from '../endpoint/identity/daemon-process-inspection'
import { parseDaemonPidOwner } from '../endpoint/identity/daemon-pid-file-parse'
import * as pidIdentity from '../endpoint/identity/daemon-pid-identity'
import * as endpointProbe from '../endpoint/publication/daemon-endpoint-probe'
import { DaemonEndpointOwnershipError } from './daemon-endpoint-adoption'
import { claimAndUnlinkDaemonPidFile } from './daemon-pid-cleanup'
import { assertNoLiveGuardBeforeSpawn } from './daemon-preflight-guard'
import { isTargetDaemonProcessExited } from './daemon-process-exit-probe'
import type { OnIncumbentReplacedCallback } from './daemon-spawner-types'
import { isFileMissing } from '#shared/errors/errno-code'

/** `unverifiable` delays a launch; only `live` (this exact incarnation, proven by argv and start time) vetoes it. */
type DaemonGuardLiveness = 'exited' | 'live' | 'unverifiable'

// Matches the daemon's own shutdown drain, the only reason a live owner lacks an endpoint.
const UNVERIFIABLE_GUARD_GRACE_MS = 5_000
const GUARD_POLL_MS = 100
const DAEMON_ARGV_MARKERS = ['daemon-entry', 'daemon-relay-entry', 'orca-terminal-host']

function argvLaunchNonce(commandLine: string): string | null {
  const args = commandLine.split(commandLine.includes('\0') ? '\0' : /\s+/)
  const index = args.indexOf('--launch-nonce')
  return index === -1 ? null : (args[index + 1] ?? null)
}

/** A signal-live PID proves nothing: the OS hands a dead daemon's PID to unrelated processes. */
async function inspectGuardOwnerLiveness(
  owner: DaemonPidOwner,
  socketPath: string,
  tokenPath: string
): Promise<DaemonGuardLiveness> {
  if (isTargetDaemonProcessExited(owner.pid, owner)) {
    return 'exited'
  }
  const { pid, startedAtMs, launchNonce } = owner
  let commandLine: string | undefined
  const evidence = await incarnationEvidence.probeDaemonProcessIdentity(
    startedAtMs === null || !launchNonce ? null : { identity: { pid, startedAtMs, launchNonce } },
    { socketPath, tokenPath },
    {
      readCommandLine: async (target, platform) => {
        commandLine = await readProcessCommandLine(target, platform)
        return commandLine
      }
    }
  )
  if (evidence.state !== 'unknown') {
    return evidence.state === 'present' ? 'live' : 'exited'
  }
  if (evidence.reason !== 'command_line_mismatch' || commandLine === undefined) {
    return 'unverifiable'
  }
  // A handed-over daemon keeps its staged paths in argv, so only its nonce ties it to this incarnation.
  const nonce = argvLaunchNonce(commandLine)
  if (nonce !== null) {
    return nonce === launchNonce ? 'live' : 'exited'
  }
  const argv = commandLine
  return DAEMON_ARGV_MARKERS.some((marker) => argv.includes(marker)) ? 'unverifiable' : 'exited'
}

/**
 * Wait out a retiring daemon's short post-unlink exit drain while the endpoint stays proven dead.
 * Returns the final liveness verdict; breaks immediately if the endpoint stops being proven dead
 * or cancellation fires.
 */
export async function waitForDrainingOwnerExit(params: {
  owner: DaemonPidOwner | null | undefined
  socketPath: string
  tokenPath: string
  probeEndpoint: (socketPath: string) => Promise<endpointProbe.SocketProbeOutcome>
  waitMs: number
  pollMs: number
  isCanceled?: () => boolean
  allowDrainWait: boolean
}): Promise<DaemonGuardLiveness> {
  const {
    owner,
    socketPath,
    tokenPath,
    probeEndpoint,
    waitMs,
    pollMs,
    isCanceled,
    allowDrainWait
  } = params
  if (!owner) {
    return 'exited'
  }
  let liveness = await inspectGuardOwnerLiveness(owner, socketPath, tokenPath)
  if (!allowDrainWait || liveness !== 'live') {
    return liveness
  }
  const deadline = Date.now() + waitMs
  while (Date.now() < deadline && !isCanceled?.()) {
    if (!endpointProbe.endpointIsProvenDead(await probeEndpoint(socketPath))) {
      break
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs))
    if (isCanceled?.()) {
      break
    }
    const next = await inspectGuardOwnerLiveness(owner, socketPath, tokenPath)
    if (next === 'exited') {
      return 'exited'
    }
    // Preserve confirmed liveness across inconclusive ('unverifiable') polls until positive exit.
  }
  return 'live'
}

/** Only ESRCH proves exit; EPERM (Windows ERROR_ACCESS_DENIED included) or any other error leaves it unconfirmed. */
export async function waitForProcessExit(
  pid: number,
  timeoutMs: number,
  pollMs = GUARD_POLL_MS
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      process.kill(pid, 0)
    } catch (error) {
      return pidIdentity.isNoSuchProcessError(error)
    }
    if (Date.now() >= deadline) {
      return false
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs))
  }
}

async function isPidFileMissing(pidPath: string): Promise<boolean> {
  try {
    await readFile(pidPath, 'utf8')
    return false
  } catch (error) {
    return isFileMissing(error)
  }
}

/**
 * Non-destructive wait-only exit confirmation for an unattributed observed incumbent whose
 * socket and PID file vanished mid-retire: never signals, never unlinks, and only returns true
 * after positive owner exit with pidPath still ENOENT and endpoint still proven dead.
 */
export async function waitForUnattributedObservedExit(
  incumbent: DaemonPidOwner | null,
  owners: readonly (DaemonPidOwner | null | undefined)[],
  paths: { pidPath: string; socketPath: string; tokenPath: string },
  mayReplace: () => boolean,
  isCanceled: () => boolean
): Promise<boolean> {
  if (
    !incumbent ||
    !mayReplace() ||
    !owners.every((owner) => !owner || sameEndpointIdentity(incumbent, owner))
  ) {
    return false
  }
  const { pidPath, socketPath, tokenPath } = paths
  if (
    !(await isPidFileMissing(pidPath)) ||
    !endpointProbe.endpointIsProvenDead(await endpointProbe.probeSocketConnect(socketPath))
  ) {
    return false
  }
  const liveness = await waitForDrainingOwnerExit({
    owner: incumbent,
    socketPath,
    tokenPath,
    probeEndpoint: endpointProbe.probeSocketConnect,
    waitMs: 3_000,
    pollMs: GUARD_POLL_MS,
    isCanceled,
    allowDrainWait: true
  })
  if (liveness !== 'exited' || isCanceled() || !mayReplace()) {
    return false
  }
  return (
    (await isPidFileMissing(pidPath)) &&
    endpointProbe.endpointIsProvenDead(await endpointProbe.probeSocketConnect(socketPath))
  )
}

/** A timed-out exit wait may defer to the identity-based preflight only while nothing can serve the endpoint. */
export async function deferUnexitedOwnerToPreflight(
  status: 'replaced' | 'timeout',
  socketPath: string,
  replacedMessage: string
): Promise<{ cleaned: false; killedCount: 0 }> {
  if (status === 'replaced') {
    throw new DaemonEndpointOwnershipError(replacedMessage)
  }
  if (!endpointProbe.endpointIsProvenDead(await endpointProbe.probeSocketConnect(socketPath))) {
    throw new DaemonEndpointOwnershipError(
      'Daemon cleanup aborted: could not verify the terminal daemon endpoint'
    )
  }
  return { cleaned: false, killedCount: 0 }
}

/**
 * Resolve every known owner before a cold spawn. An exited or recycled PID releases at once; an
 * owner that cannot be verified is released once the endpoint has stayed proven dead for the grace.
 */
async function settleLaunchGuardsBeforeSpawn(params: {
  getKnownOwner: (() => DaemonPidOwner | null) | undefined
  onIncumbentReplaced?: OnIncumbentReplacedCallback
  socketPath: string
  tokenPath: string
  signal?: AbortSignal
  preserveLive?: boolean
  graceMs?: number
}): Promise<DaemonPidOwner[]> {
  const settled: DaemonPidOwner[] = []
  const { getKnownOwner, socketPath, tokenPath } = params
  if (!getKnownOwner) {
    return settled
  }
  const graceDeadlineMs = Date.now() + (params.graceMs ?? UNVERIFIABLE_GUARD_GRACE_MS)
  for (let i = 0; i < 64; i++) {
    const guard = getKnownOwner()
    if (!guard || settled.some((prev) => sameEndpointIdentity(prev, guard))) {
      break
    }
    let liveness = await inspectGuardOwnerLiveness(guard, socketPath, tokenPath)
    while (liveness !== 'exited' && !(params.preserveLive && liveness === 'live')) {
      params.signal?.throwIfAborted()
      // Time may resolve an unprovable owner only while nothing can be serving on the endpoint.
      if (!endpointProbe.endpointIsProvenDead(await endpointProbe.probeSocketConnect(socketPath))) {
        throw new DaemonEndpointOwnershipError(
          'Daemon replacement aborted: a newer live daemon was observed during startup'
        )
      }
      if (Date.now() >= graceDeadlineMs) {
        break
      }
      await new Promise((resolve) => setTimeout(resolve, GUARD_POLL_MS))
      liveness = await inspectGuardOwnerLiveness(guard, socketPath, tokenPath)
    }
    if (liveness === 'live') {
      throw new DaemonEndpointOwnershipError(
        'Daemon replacement aborted: the existing daemon is still running without its endpoint'
      )
    }
    settled.push(guard)
    params.onIncumbentReplaced?.(guard, { confirmedAbsentOnly: true })
  }
  return settled
}

/** Reconnect may release a recycled PID, but must not stop an owner that lost its socket. */
export async function canLaunchAfterPreservedExit(
  paths: { socketPath: string; tokenPath: string; pidPath: string },
  incumbent: DaemonPidOwner | null,
  mayReplace: () => boolean,
  signal?: AbortSignal
): Promise<boolean> {
  const endpointDead = async () =>
    endpointProbe.endpointIsProvenDead(await endpointProbe.probeSocketConnect(paths.socketPath))
  if (!(await endpointDead())) {
    return false
  }
  if (!incumbent) {
    return isPidFileMissing(paths.pidPath)
  }
  try {
    await settleLaunchGuardsBeforeSpawn({
      ...paths,
      getKnownOwner: () => incumbent,
      preserveLive: true,
      signal
    })
  } catch (error) {
    if (error instanceof DaemonEndpointOwnershipError) {
      return false
    }
    throw error
  }
  if (!(await endpointDead()) || !mayReplace()) {
    return false
  }
  return claimAndUnlinkDaemonPidFile(paths.pidPath, (contents) => {
    const owner = parseDaemonPidOwner(contents)
    return !!owner && sameEndpointIdentity(owner, incumbent)
  })
}

/** Async settlement for the owners known before a spawn, plus the synchronous last-instant recheck. */
export function createLaunchGuard(
  paths: { socketPath: string; tokenPath: string },
  getKnownOwner: (() => DaemonPidOwner | null) | undefined,
  onIncumbentReplaced?: OnIncumbentReplacedCallback,
  signal?: AbortSignal
) {
  let settled: DaemonPidOwner[] = []
  return {
    settle: async (): Promise<void> => {
      settled = await settleLaunchGuardsBeforeSpawn({
        ...paths,
        getKnownOwner,
        onIncumbentReplaced,
        signal
      })
    },
    assertNoLive: (): void =>
      assertNoLiveGuardBeforeSpawn(getKnownOwner, onIncumbentReplaced, settled)
  }
}
