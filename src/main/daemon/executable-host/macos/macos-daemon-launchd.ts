import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { errorMessage } from '#shared/errors/error-message'
import { runProcess } from '@orca/process-host'
import { rm } from '../../../filesystem/asar-transparent-fs'
import { DaemonClient } from '../../transport/client/daemon-client'
import {
  DaemonEndpointOwnershipError,
  holdDaemonAdoptionLease
} from '../../launch/daemon-endpoint-adoption'
import { DaemonStartError } from '../../launch/daemon-start-error'
import { buildMacDaemonLaunchJob, type MacDaemonLaunchOptions } from './macos-daemon-launch-job'
import { macDaemonJobLabel } from './macos-daemon-job-label'
import {
  fallBackToFork,
  setLastMacDaemonForkReason,
  type MacDaemonForkReason,
  type MacStableLaunchFallbackReason
} from './macos-daemon-fork-reason'
import type { DaemonProcessHandle } from '../../launch/daemon-spawner'
import { removeBunDaemonRun } from '../../launch/bun-daemon-run-record'
import { DAEMON_SHUTDOWN_TIMEOUT_MS } from '../../launch/daemon-shutdown-deadline'
import * as macBundle from './macos-daemon-bundle'
import * as bundleRetire from './macos-daemon-bundle-retirement'
import * as jobState from './macos-daemon-job-state'
import { readMacDaemonRecoveryJob } from './macos-retired-daemon-jobs'
import { getPsProcessIdentityAsync } from '../../endpoint/identity/daemon-process-identity-query'
import { START_TIME_TOLERANCE_MS } from '../../endpoint/identity/daemon-process-start-time'
import {
  discoverRetiredMacPrimary,
  hasMacPrimaryMovedAside,
  RetiredMacPrimaryBlockedError
} from './macos-retired-primary'
import { recoverBlockingMacDaemonJob } from './macos-daemon-slot-recovery'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import { markDaemonReady, startDaemonHealthProbe } from '../../observability/daemon-runtime-health'
import type { BunAotDaemonLaunch } from '../../../bun-runtime/bun-aot-runtime-health'
import { killUnreadyMacDaemonJob, removeUnreadyMacDaemonPidFile } from './macos-unready-daemon-job'

const BOOTSTRAP_TIMEOUT_MS = 10_000
export const STARTUP_TIMEOUT_MS = 15_000
const JOB_CHECK_INTERVAL_MS = 250
/** launchd may register the job after its `launchctl` was stopped, so an early "missing" proves nothing. */
const LATE_BOOTSTRAP_WAIT_MS = 2_000
const CONNECT_RETRY_INTERVAL_MS = 25
/** Held back from a Bun attempt so the Node helper can still copy, bootstrap and answer. */
const NODE_RETRY_BUDGET_MS = BOOTSTRAP_TIMEOUT_MS + STARTUP_TIMEOUT_MS + 5_000
const KILLED_JOB_EXIT_WAIT_MS = 2_000

export type MacStableBundleLaunchResult =
  | { kind: 'launched'; handle: DaemonProcessHandle }
  | { kind: 'fallback'; reason: MacDaemonForkReason; bunLaunch?: BunAotDaemonLaunch }

const timeLeftBucket = (ms: number): BunAotDaemonLaunch['launch_time_left'] =>
  ms <= 0 ? 'none' : ms < 5_000 ? 'lt_5s' : ms < 10_000 ? '5s_10s' : 'gte_10s'

const waitBucket = (ms: number): BunAotDaemonLaunch['previous_job_wait'] =>
  ms < 1_000 ? 'lt_1s' : ms < 3_000 ? '1s_3s' : 'gte_3s'

/** Leaves Node time for bootstrap and readiness, and the fork fallback its turn before the deadline. */
export function nodePrepareByMs(deadlineMs: number): number {
  return deadlineMs - BOOTSTRAP_TIMEOUT_MS - STARTUP_TIMEOUT_MS
}

/** A staged handover keeps its old host and chats run without a relay, so neither needs a longer wait. */
const isOnlyTerminalHost = (options: MacDaemonLaunchOptions): boolean =>
  !options.stagedMacHandover && options.entryFileName !== 'daemon-relay-entry.js'

/** A job that never ran after a slow `launchctl` says nothing about its runtime. */
function reasonUnlessNeverRan(
  isBootstrapTimedOut: boolean,
  state: Awaited<ReturnType<typeof jobState.readMacDaemonStartupJobState>>,
  reason: MacStableLaunchFallbackReason
): MacStableLaunchFallbackReason {
  return isBootstrapTimedOut && (state === 'missing' || state === 'starting')
    ? 'bootstrap-refused'
    : reason
}

/** One launch on one runtime; the fallback result carries its per-call reason. */
export async function launchMacDaemonJob(
  options: MacDaemonLaunchOptions,
  deadlineMs: number,
  signal: AbortSignal | undefined,
  /** A checked copy of the Bun daemon; without one this launches Node. */
  bunBundle?: macBundle.MacDaemonBundle,
  nodeReadyToStartByMs = nodePrepareByMs(deadlineMs)
): Promise<MacStableBundleLaunchResult> {
  signal?.throwIfAborted()
  setLastMacDaemonForkReason(null)
  options.onProgress?.('daemon-start')
  const isBun = bunBundle !== undefined
  const bunReadyByMs = deadlineMs - NODE_RETRY_BUDGET_MS
  const bunLaunch: BunAotDaemonLaunch = {
    launch_step: 'before_bootstrap',
    launch_time_left: timeLeftBucket(bunReadyByMs - Date.now())
  }
  const fallBack = (
    reason: MacStableLaunchFallbackReason,
    error: unknown
  ): MacStableBundleLaunchResult => {
    if (!isBun) {
      return fallBackToFork(reason, error, deadlineMs)
    }
    console.warn(`[daemon] macOS Bun terminal host failed reason=${reason}; using Node`, error)
    return { kind: 'fallback', reason, bunLaunch }
  }
  let labelSuffix = options.macLaunchdLabelSuffix
  if (options.stagedMacHandover) {
    const picked = await jobState.pickStagedMacDaemonLabelSuffix(
      options.userDataPath,
      PROTOCOL_VERSION,
      options.macLaunchdLabelSuffix
    )
    if (picked) {
      labelSuffix = picked.suffix
    } else {
      const primarySuffix = options.macLaunchdLabelSuffix
      const standbySuffix = primarySuffix ? `${primarySuffix}-ho` : 'primary-ho'
      if (await recoverBlockingMacDaemonJob(options, standbySuffix)) {
        labelSuffix = standbySuffix
      } else if (await recoverBlockingMacDaemonJob(options, primarySuffix)) {
        labelSuffix = primarySuffix
      } else {
        return fallBackToFork(
          'bootstrap-refused',
          new Error('No free macOS launchd slot available for staged handover'),
          deadlineMs
        )
      }
    }
  }
  signal?.throwIfAborted()
  let label = macDaemonJobLabel(options.userDataPath, PROTOCOL_VERSION, labelSuffix)
  const domain = `gui/${process.getuid?.()}`
  let service = `${domain}/${label}`
  // Reserve time after preparation for bootstrap and readiness.
  const prepareByMs = isBun ? bunReadyByMs : nodeReadyToStartByMs
  const remainingMs = prepareByMs - Date.now()
  const timeoutSignal = remainingMs > 0 ? AbortSignal.timeout(remainingMs) : AbortSignal.abort()
  const prepareSignal = signal ? AbortSignal.any([timeoutSignal, signal]) : timeoutSignal
  const root = macBundle.getMacDaemonBundleRoot(options.userDataPath)
  const prepareFailure = () => (timeoutSignal.aborted ? 'deadline' : 'prepare-failed')
  let bundle: macBundle.MacDaemonBundle
  const nodeTrace = isBun ? undefined : options.trace
  if (nodeTrace) {
    nodeTrace.nodeCopy = 'unfinished'
  }
  try {
    bundle =
      bunBundle ??
      (await macBundle.materializeMacDaemonBundle(root, prepareSignal, options.entryFileName))
    if (nodeTrace) {
      nodeTrace.nodeCopy = bundle.reused ? 'ready' : 'made'
    }
  } catch (error) {
    signal?.throwIfAborted()
    return fallBack(prepareFailure(), error)
  }
  signal?.throwIfAborted()
  if (!options.stagedMacHandover) {
    void bundleRetire.retireOtherMacDaemonCopies(
      root,
      bundle.directory,
      macBundle.MAC_DAEMON_COPY_PREFIX
    )
  }
  let isBootstrapTimedOut = false
  // Permit fallback only after proving this job cannot start.
  const abandon = async (
    reason: MacStableLaunchFallbackReason,
    error: unknown
  ): Promise<MacStableBundleLaunchResult> => {
    if (isBun && reason === 'deadline') {
      await killUnreadyMacDaemonJob(options, labelSuffix)
    }
    // The readiness wait already gave a never-run job its time to spawn.
    const neverRunWaitMs = reason === 'deadline' ? 0 : undefined
    const releaseWaitMs = isBun ? Date.now() + KILLED_JOB_EXIT_WAIT_MS : undefined
    if (!(await jobState.releaseMacDaemonJob(service, releaseWaitMs, undefined, neverRunWaitMs))) {
      const base = errorMessage(error)
      throw new DaemonStartError(
        isBootstrapTimedOut ? 'launchctl_timeout' : 'launchd_job_unverified',
        `macOS launchd abandon failed (${reason}): ${base}`,
        { cause: error }
      )
    }
    if (isBun) {
      await removeUnreadyMacDaemonPidFile(options.pidPath, options.launchNonce)
    }
    if (isBun && reason === 'deadline') {
      // Killed above, so its record would count as a crash; one that exited by itself keeps it.
      await removeBunDaemonRun(options.runtimeDir, options.launchNonce)
    }
    macBundle.releaseMacDaemonCopy(bundle.directory)
    // A late job without its program would hold the label; with it, it sees the taken endpoint and exits.
    // After a missed deadline the next app start may try this Bun copy again.
    if (!isBootstrapTimedOut && !(isBun && reason === 'deadline')) {
      void bundleRetire.retireUnusedMacDaemonCopy(bundle.directory)
    }
    return fallBack(reason, error)
  }

  // Old-job retirement must leave enough time for bootstrap and readiness.
  const releaseByMs = Math.min(
    Date.now() + DAEMON_SHUTDOWN_TIMEOUT_MS + 2_000,
    deadlineMs - BOOTSTRAP_TIMEOUT_MS - STARTUP_TIMEOUT_MS
  )
  const releaseStartedAt = performance.now()
  const canRecoverSlot = !labelSuffix || labelSuffix.endsWith('-ho')
  const canceled = () => signal?.aborted || options.recovery?.isCanceled() === true
  // A daemon that moved aside keeps the slot until its chats end, so waiting for it gains nothing.
  const isHeldForChats =
    !labelSuffix &&
    !options.stagedMacHandover &&
    (await hasMacPrimaryMovedAside(options.runtimeDir))
  if (
    isHeldForChats ||
    (!(await jobState.releaseMacDaemonJob(
      service,
      releaseByMs,
      canceled,
      undefined,
      options.onPreviousJob
    )) &&
      (!canRecoverSlot || !(await recoverBlockingMacDaemonJob(options, labelSuffix))))
  ) {
    // Leave unconfirmed descendants intact. A proven-retired primary can coexist with the standby slot.
    const standby = macDaemonJobLabel(options.userDataPath, PROTOCOL_VERSION, 'primary-ho')
    const blocked =
      'A macOS terminal service from an earlier launch is still registered. Restart terminals from Settings → Manage Sessions.'
    if (
      labelSuffix ||
      options.stagedMacHandover ||
      canceled() ||
      !(isHeldForChats || (await discoverRetiredMacPrimary(options.runtimeDir)))
    ) {
      throw new DaemonStartError('launchd_slot_busy', blocked)
    }
    // Without the wait above, the standby's previous daemon may still be exiting.
    const standbyByMs = isHeldForChats ? releaseByMs : Date.now()
    if (!(await jobState.releaseMacDaemonJob(`${domain}/${standby}`, standbyByMs, canceled))) {
      throw new RetiredMacPrimaryBlockedError(blocked)
    }
    labelSuffix = 'primary-ho'
    label = standby
    service = `${domain}/${label}`
  }
  bunLaunch.previous_job_wait = waitBucket(performance.now() - releaseStartedAt)
  signal?.throwIfAborted()
  // Remove the plist after bootstrap because its inherited environment may contain credentials.
  const jobPath = join(bundle.directory, `launch-${options.launchNonce}.plist`)
  const removeJobFile = (): Promise<void> => rm(jobPath, { force: true }).catch(() => {})
  try {
    prepareSignal.throwIfAborted()
    await writeFile(jobPath, JSON.stringify(buildMacDaemonLaunchJob(options, bundle, label)), {
      mode: 0o600,
      flag: 'wx'
    })
    const converted = await runProcess({
      program: '/usr/bin/plutil',
      args: ['-convert', 'xml1', jobPath],
      timeoutMs: 5_000,
      maxOutputBytes: 8192,
      signal: prepareSignal
    })
    if (converted.code !== 0 || converted.timedOut) {
      throw new Error('Could not write the macOS terminal service job')
    }
  } catch (error) {
    await removeJobFile()
    signal?.throwIfAborted()
    return fallBack(prepareFailure(), error)
  }
  try {
    signal?.throwIfAborted()
    options.beforeSpawn?.()
  } catch (error) {
    await removeJobFile()
    throw error
  }
  // Do not inherit the preparation abort signal: interrupted bootstrap leaves job ownership unknown.
  const healthProbe = startDaemonHealthProbe(
    { forkEntryPath: options.entryFileName ?? '' },
    isBun ? 'jit_daemon' : null
  )
  options.onProgress?.('daemon-bootstrap')
  bunLaunch.launch_step = 'bootstrap'
  const bootstrap = await runProcess({
    program: '/bin/launchctl',
    args: ['bootstrap', domain, jobPath],
    timeoutMs: BOOTSTRAP_TIMEOUT_MS,
    maxOutputBytes: 8192
  }).finally(removeJobFile)
  // After a timeout launchd may still have the job, so ask it below instead of giving up.
  isBootstrapTimedOut = bootstrap.timedOut
  const trustMissingAtMs = isBootstrapTimedOut ? Date.now() + LATE_BOOTSTRAP_WAIT_MS : 0
  if (isBootstrapTimedOut) {
    console.warn('[daemon] launchctl bootstrap timed out; checking whether the job started')
  } else if (bootstrap.code !== 0) {
    return await abandon('bootstrap-refused', new Error('launchd refused the terminal service'))
  } else {
    bunLaunch.launch_step = 'waiting_for_answer'
  }

  options.onProgress?.('daemon-connect')
  const noteCompetingOwner = (owner: ReturnType<DaemonClient['getDaemonIdentity']>): void => {
    if (owner && owner.launchNonce !== options.launchNonce) {
      options.onLiveOwnerObserved?.(owner)
    }
  }
  const client = new DaemonClient({
    socketPath: options.socketPath,
    tokenPath: options.tokenPath,
    assertControlIdentity: noteCompetingOwner
  })
  // Clamp readiness polling inside deadlineMs (leaving 1 s margin for abandon's releaseMacDaemonJob).
  const baseReadyByMs = Math.min(
    Date.now() + STARTUP_TIMEOUT_MS,
    isBun ? bunReadyByMs : deadlineMs - 1_000
  )
  let readyByMs = baseReadyByMs
  let kickstarted = false
  let nextJobCheckMs = 0
  let runningProgress: NodeJS.Timeout | undefined
  try {
    for (;;) {
      try {
        if (Date.now() >= readyByMs) {
          throw new Error('Timed out waiting for macOS terminal service before handoff deadline')
        }
        await client.ensureConnectedWithin(Math.max(1, readyByMs - Date.now()))
        break
      } catch (error) {
        client.disconnect()
        if (Date.now() >= Math.min(nextJobCheckMs, readyByMs)) {
          // A helper refused at exec cannot answer; fall back once its job stops or readiness times out.
          const state = await jobState.readMacDaemonStartupJobState(service)
          nextJobCheckMs = Date.now() + JOB_CHECK_INTERVAL_MS
          bunLaunch.launch_job = state === 'unverifiable' ? 'unreadable' : state
          if (state === 'stopped' || (state === 'missing' && Date.now() >= trustMissingAtMs)) {
            return await abandon(
              reasonUnlessNeverRan(isBootstrapTimedOut, state, 'exited-before-ready'),
              error
            )
          }
          if (state === 'running' && !isBun && isOnlyTerminalHost(options)) {
            readyByMs = deadlineMs - 1_000
            // A single handshake can occupy the entire extension, with no further job polls.
            if (options.onProgress && !runningProgress && readyByMs > baseReadyByMs) {
              runningProgress = setTimeout(
                () => options.onProgress?.('daemon-running'),
                Math.max(0, baseReadyByMs - Date.now())
              )
            }
          }
          if (Date.now() >= (signal?.aborted ? baseReadyByMs : readyByMs)) {
            return await abandon(
              reasonUnlessNeverRan(isBootstrapTimedOut, state, 'deadline'),
              error
            )
          }
          // launchd can register a RunAtLoad job without ever spawning it.
          if (state === 'starting' && !kickstarted) {
            kickstarted = true
            await jobState.kickstartMacDaemonJob(service, readyByMs)
          }
        }
        await delay(Math.max(1, Math.min(CONNECT_RETRY_INTERVAL_MS, readyByMs - Date.now())))
      }
    }
  } finally {
    clearTimeout(runningProgress)
  }
  const owner = client.getDaemonIdentity()
  if (!owner || owner.launchNonce !== options.launchNonce) {
    noteCompetingOwner(owner)
    client.disconnect()
    // Let the fork launcher adopt the competing endpoint normally.
    if (!(await jobState.releaseMacDaemonJob(service, baseReadyByMs))) {
      throw new DaemonEndpointOwnershipError(
        'Could not verify the competing macOS terminal service'
      )
    }
    const error = new DaemonEndpointOwnershipError('Another daemon owns the terminal endpoint')
    return fallBackToFork('endpoint-taken', error, deadlineMs)
  }
  markDaemonReady(healthProbe, owner)
  const shutdown = async (): Promise<void> => {
    const job = await readMacDaemonRecoveryJob(
      options.userDataPath,
      options.runtimeDir,
      PROTOCOL_VERSION,
      labelSuffix
    )
    if (!job || job.pid !== owner.pid || job.launchNonce !== owner.launchNonce) {
      return
    }
    const identity = await getPsProcessIdentityAsync(job.pid)
    if (
      identity?.startedAtMs &&
      Math.abs(identity.startedAtMs - owner.startedAtMs) <= START_TIME_TOLERANCE_MS
    ) {
      await removeBunDaemonRun(options.runtimeDir, owner.launchNonce ?? null)
      await jobState.stopMacDaemonJob(service)
    }
  }
  return {
    kind: 'launched',
    handle: await holdDaemonAdoptionLease(
      { launchNonce: options.launchNonce, shutdown },
      {
        socketPath: options.socketPath,
        tokenPath: options.tokenPath,
        pidPath: options.pidPath,
        connectedClient: client
      }
    )
  }
}
