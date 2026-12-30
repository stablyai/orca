import type { DaemonReplaceReason } from '#shared/telemetry/daemon-lifecycle-telemetry'
import {
  sameEndpointIdentity,
  type DaemonPidOwner
} from '../endpoint/identity/daemon-endpoint-incarnation'
import { inspectProcessLiveness } from '../endpoint/identity/daemon-process-inspection'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import { trackDaemonReplaced } from '../observability/daemon-lifecycle-event'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import type { DaemonClient } from '../transport/client/daemon-client'
import { DaemonEndpointOwnershipError } from './daemon-endpoint-adoption'
import { isTargetDaemonProcessExited } from './daemon-endpoint-exit-wait'
import type { LiveHandoverAttemptResult } from './daemon-live-handover'
import {
  endpointIsProvenDead,
  probeSocketConnect
} from '../endpoint/publication/daemon-endpoint-probe'
import { readPidRecord } from './daemon-cleanup-probes'
import { daemonMayStillRunFromPidRecord } from './daemon-legacy-process-liveness'
import { claimAndUnlinkDaemonPidFile } from './daemon-pid-cleanup'
import type { cleanupDaemonForProtocol } from './daemon-protocol-cleanup'
import type { DaemonProcessHandle } from './daemon-spawner'
import type { OnIncumbentReplacedCallback } from './daemon-spawner-types'
import type { StaleDaemonKillOutcome } from './daemon-stale-kill'
import { stopStaleDaemonRunningNothing } from './daemon-stale-ended-agents-stop'

export type StaleDaemonReplacementDeps = {
  cleanupIdleDaemon: typeof cleanupDaemonForProtocol
}

/**
 * Replaces an idle stale/mismatched daemon, or hands over / preserves a busy one while keeping
 * one authenticated client across idle cleanup, handover, and preservation so there is no
 * zero-client self-retirement gap.
 */
export async function replaceStaleOrMismatchedDaemon(
  params: {
    runtimeDir: string
    stalePackagedBundle: boolean
    pidRecordPid?: number
    expectedOwner?: DaemonEndpointIdentity
    isCanceled?: () => boolean
    releaseAdoptionClient: () => void
    takeAdoptionClient?: () => DaemonClient | null
    preserveDaemon: (
      mode?: 'degraded-new-pty-fallback',
      connectedClient?: DaemonClient
    ) => Promise<DaemonProcessHandle>
    tryLiveHandover?: (options?: {
      incumbentIdentity?: DaemonEndpointIdentity
      incumbentPid?: number
      incumbentClient?: DaemonClient
      onIncumbentRetiring?: () => void
    }) => Promise<LiveHandoverAttemptResult>
    onIncumbentReplaced?: OnIncumbentReplacedCallback
  },
  deps: StaleDaemonReplacementDeps
): Promise<DaemonProcessHandle | null> {
  const cleanupIdle = deps.cleanupIdleDaemon
  let adoptedForCleanup: DaemonClient | undefined = params.takeAdoptionClient?.() ?? undefined
  if (!adoptedForCleanup) {
    params.releaseAdoptionClient()
  }
  const incumbent = params.expectedOwner ?? adoptedForCleanup?.getDaemonIdentity() ?? null
  const incumbentPid = adoptedForCleanup?.getDaemonIdentity()?.pid ?? params.pidRecordPid
  const replacementLabel = params.stalePackagedBundle
    ? 'launched before the current app bundle was installed'
    : 'launched from a different app path'
  let shutdownAccepted = false
  try {
    const { cleaned, idleOutcome } = await cleanupIdle(
      params.runtimeDir,
      PROTOCOL_VERSION,
      params.expectedOwner ?? incumbentPid,
      {
        isCanceled: params.isCanceled,
        idleOnly: true,
        keepClientOnBusy: true,
        ...(adoptedForCleanup ? { existingClient: adoptedForCleanup } : {}),
        ...(incumbentPid !== undefined ? { observedPid: incumbentPid } : {}),
        onShutdownAccepted: () => {
          shutdownAccepted = true
          trackDaemonReplaced(params.stalePackagedBundle ? 'stale_bundle' : 'different_app_path', 0)
          if (params.expectedOwner) {
            params.onIncumbentReplaced?.(params.expectedOwner, { provenStopped: false })
          }
        },
        onLiveOwnerObserved: (owner) =>
          params.onIncumbentReplaced?.(owner, { unprovenLiveOwner: true })
      }
    )
    if (!cleaned) {
      if (idleOutcome === 'replaced') {
        // A concurrent fresh daemon already claimed the endpoint while the old one retired; adopt it normally.
        console.warn('[daemon] Adopting fresh replacement daemon that claimed the endpoint')
        adoptedForCleanup?.disconnect()
        adoptedForCleanup = undefined
        return await params.preserveDaemon()
      }
      if (idleOutcome === 'retiring-timeout') {
        // Daemon already acknowledged shutdownIfIdle and closed its endpoint; never hand over or preserve it.
        throw new DaemonEndpointOwnershipError(
          'Daemon replacement aborted: the retiring idle daemon did not exit in time'
        )
      }
      if (params.isCanceled?.()) {
        throw new DaemonEndpointOwnershipError('Daemon handover canceled', { canceled: true })
      }
      const handover = await params.tryLiveHandover?.({
        incumbentIdentity: params.expectedOwner,
        incumbentPid,
        ...(adoptedForCleanup?.isConnected() ? { incumbentClient: adoptedForCleanup } : {}),
        onIncumbentRetiring: () => {
          if (params.expectedOwner) {
            params.onIncumbentReplaced?.(params.expectedOwner, { provenStopped: false })
          }
        }
      })
      if (handover?.status === 'handed-over') {
        return handover.handle
      }
      // Incumbent crashed before handover connected: proceed to launch without a competing replaced event.
      if (handover?.status === 'incumbent-exited') {
        return null
      }
      // Live handover was refused. A stale bundle daemon may hold only ended agents its old code
      // never retires: stop it, but only with all their output collected.
      if (
        handover?.status === 'declined' &&
        params.stalePackagedBundle &&
        (await stopStaleDaemonRunningNothing(params.runtimeDir, incumbent, {
          isCanceled: params.isCanceled,
          adoptionClient: adoptedForCleanup?.isConnected() ? adoptedForCleanup : undefined,
          onStopAccepted: () => {
            trackDaemonReplaced('stale_bundle', 0)
            if (params.expectedOwner) {
              params.onIncumbentReplaced?.(params.expectedOwner, { provenStopped: false })
            }
          }
        }))
      ) {
        if (params.expectedOwner) {
          params.onIncumbentReplaced?.(params.expectedOwner, { confirmedAbsentOnly: true })
        }
        console.warn(
          '[daemon] Replaced daemon launched before the current app bundle was installed'
        )
        return null
      }
      console.warn(
        `[daemon] Preserving daemon ${replacementLabel} because it is not idle or could not retire cleanly`
      )
      const preservedClient = adoptedForCleanup?.isConnected() ? adoptedForCleanup : undefined
      adoptedForCleanup = undefined
      return await params.preserveDaemon(undefined, preservedClient)
    }
    if (!shutdownAccepted) {
      return null
    }
    if (params.expectedOwner) {
      params.onIncumbentReplaced?.(params.expectedOwner, { confirmedAbsentOnly: true })
    }
  } finally {
    adoptedForCleanup?.disconnect()
  }
  console.warn(
    params.stalePackagedBundle
      ? '[daemon] Replaced idle daemon launched before the current app bundle was installed'
      : '[daemon] Replaced idle daemon launched from a different app path'
  )
  return null
}

export async function reclaimPreviousBootDaemonPid(
  pidPath: string,
  socketPath: string,
  isCanceled: () => boolean,
  expected?: DaemonPidOwner
): Promise<boolean> {
  const record = await readPidRecord(pidPath)
  if (!record || (expected && !sameEndpointIdentity(expected, record.owner))) {
    return false
  }
  // Another cleanup can temporarily hold the path, so prove exit from the captured record.
  return (
    !(await daemonMayStillRunFromPidRecord(record.contents)) &&
    !isCanceled() &&
    endpointIsProvenDead(await probeSocketConnect(socketPath)) &&
    claimAndUnlinkDaemonPidFile(pidPath, (text) => text === record.contents && !isCanceled())
  )
}

/** Process-level recovery for an unresponsive incumbent, separating kill attribution from confirmed absence. */
export async function recoverUnresponsivePreflightIncumbent(params: {
  incumbent: DaemonPidOwner | null
  callerGuardOwner?: DaemonPidOwner | null
  attributedReason: DaemonReplaceReason | null
  signal?: AbortSignal
  mayReplace: () => boolean
  ownershipError: (message: string) => DaemonEndpointOwnershipError
  reclaimPreviousBoot: (owner: DaemonPidOwner) => Promise<boolean>
  killStale: (
    expectedOwner: DaemonPidOwner | null,
    maySignal: () => boolean,
    onOwnerConfirmedAbsent: () => void
  ) => Promise<StaleDaemonKillOutcome>
  reprobeOwner: () => Promise<DaemonProcessHandle>
  onIncumbentReplaced?: OnIncumbentReplacedCallback
}): Promise<DaemonProcessHandle | null> {
  const { incumbent, attributedReason, mayReplace, ownershipError } = params
  const callerGuard = params.callerGuardOwner ?? null
  const callerDiffers =
    callerGuard !== null && (!incumbent || !sameEndpointIdentity(callerGuard, incumbent))
  const prevBootReclaimed =
    !mayReplace() && incumbent ? await params.reclaimPreviousBoot(incumbent) : false
  if (
    !mayReplace() &&
    incumbent &&
    !prevBootReclaimed &&
    inspectProcessLiveness(incumbent.pid).status !== 'exited'
  ) {
    if (callerDiffers && isTargetDaemonProcessExited(callerGuard.pid, callerGuard)) {
      params.onIncumbentReplaced?.(callerGuard, { confirmedAbsentOnly: true })
    }
    params.onIncumbentReplaced?.(incumbent, { unprovenLiveOwner: true })
    throw ownershipError('Terminal daemon recovery requires a new confirmation')
  }
  let killTargetAbsent = false
  // Carry a known owner as a launch guard when pidPath vanished/tore or held a different dead record, never as signal authorization.
  const killExpected = prevBootReclaimed
    ? callerDiffers
      ? callerGuard
      : null
    : (incumbent ?? callerGuard)
  const maySignal = incumbent && !prevBootReclaimed ? mayReplace : () => false
  const killOutcome = await params.killStale(killExpected, maySignal, () => {
    killTargetAbsent = true
  })
  // Bind absence proof to the exact target: reclaiming previous-boot X never proves live callerGuard A absent.
  const absentTarget = killExpected ?? (prevBootReclaimed ? incumbent : null)
  const targetConfirmedAbsent = killExpected
    ? killTargetAbsent || isTargetDaemonProcessExited(killExpected.pid, killExpected)
    : prevBootReclaimed
  if (killOutcome.killed) {
    trackDaemonReplaced(attributedReason ?? 'failed_health_check', attributedReason ? 0 : null)
    if (incumbent) {
      params.onIncumbentReplaced?.(incumbent)
    }
  } else if (absentTarget && targetConfirmedAbsent) {
    params.onIncumbentReplaced?.(absentTarget, { confirmedAbsentOnly: true })
  }
  if (
    callerDiffers &&
    isTargetDaemonProcessExited(callerGuard.pid, callerGuard) &&
    (!absentTarget || !sameEndpointIdentity(callerGuard, absentTarget))
  ) {
    params.onIncumbentReplaced?.(callerGuard, { confirmedAbsentOnly: true })
  }
  // A caller guard that is merely signal-live is settled by identity before the spawn, never vetoed here.
  if (killOutcome.liveOwnerSurvived) {
    try {
      return await params.reprobeOwner()
    } catch {
      const incumbentStillUnproven =
        incumbent !== null &&
        !prevBootReclaimed &&
        !killOutcome.killed &&
        !(absentTarget && sameEndpointIdentity(incumbent, absentTarget) && targetConfirmedAbsent)
      if (incumbentStillUnproven) {
        params.onIncumbentReplaced?.(incumbent, { unprovenLiveOwner: true })
      }
      if (killOutcome.observedLiveOwner) {
        params.onIncumbentReplaced?.(killOutcome.observedLiveOwner, { unprovenLiveOwner: true })
      }
      params.signal?.throwIfAborted()
      throw ownershipError(
        'Daemon replacement aborted: the existing daemon could not be confirmed stopped'
      )
    }
  }
  if (!killOutcome.killed && attributedReason) {
    if (params.onIncumbentReplaced) {
      params.onIncumbentReplaced(null)
    } else {
      trackDaemonReplaced(attributedReason, 0)
    }
  }
  return null
}
