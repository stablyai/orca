import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { NODE_RUNTIME_DARWIN_MINIMUM_OS } from '../../../../shared/node-runtime/node-runtime-pin'
import { errorMessage } from '../../../../shared/errors/error-message'
import { runProcess } from '@orca/process-host'
import { rm } from '../../../filesystem/asar-transparent-fs'
import { compareDottedVersions } from '../../../orcad/native-runtime/native-host-abi'
import { DaemonClient } from '../../transport/client/daemon-client'
import {
  DaemonEndpointOwnershipError,
  holdDaemonAdoptionLease
} from '../../launch/daemon-endpoint-adoption'
import { buildMacDaemonLaunchJob, type MacDaemonLaunchOptions } from './macos-daemon-launch-job'
import { macDaemonJobLabel } from './macos-daemon-job-label'
import {
  fallBackToFork,
  setLastMacDaemonForkReason,
  type MacDaemonForkReason,
  type MacStableLaunchFallbackReason
} from './macos-daemon-fork-reason'
import type { DaemonProcessHandle } from '../../launch/daemon-spawner'
import { DAEMON_SHUTDOWN_TIMEOUT_MS } from '../../launch/daemon-shutdown-deadline'
import * as macBundle from './macos-daemon-bundle'
import * as bundleRetire from './macos-daemon-bundle-retirement'
import * as jobState from './macos-daemon-job-state'
import { readMacDaemonRecoveryJob } from './macos-retired-daemon-jobs'
import { getPsProcessIdentityAsync } from '../../endpoint/identity/daemon-process-identity-query'
import { START_TIME_TOLERANCE_MS } from '../../endpoint/identity/daemon-process-start-time'
import { discoverRetiredMacPrimary, RetiredMacPrimaryBlockedError } from './macos-retired-primary'
import { recoverRetiredMacDaemonJob } from './macos-retired-daemon-recovery'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import { markDaemonReady, startDaemonHealthProbe } from '../../observability/daemon-runtime-health'

const BOOTSTRAP_TIMEOUT_MS = 10_000
const STARTUP_TIMEOUT_MS = 15_000
const JOB_CHECK_INTERVAL_MS = 250
const CONNECT_RETRY_INTERVAL_MS = 25

export type MacStableBundleLaunchResult =
  | { kind: 'launched'; handle: DaemonProcessHandle }
  | { kind: 'fallback'; reason: MacDaemonForkReason }

/** Recover a verified retired service whose occupied label blocks every new launch. */
async function recoverBlockingMacDaemonJob(
  options: MacDaemonLaunchOptions,
  labelSuffix?: string
): Promise<boolean> {
  if (!options.recovery || options.recovery.isCanceled()) {
    return false
  }
  try {
    return await recoverRetiredMacDaemonJob(
      options.userDataPath,
      options.runtimeDir,
      PROTOCOL_VERSION,
      labelSuffix,
      options.recovery
    )
  } catch (error) {
    console.warn('[daemon] Could not recover the earlier macOS terminal service', error)
    return false
  }
}

/** Use a signed launchd helper to survive app updates; fallback result carries its per-call reason. */
export async function launchMacDaemonFromStableBundle(
  options: MacDaemonLaunchOptions,
  deadlineMs: number,
  signal?: AbortSignal
): Promise<MacStableBundleLaunchResult> {
  signal?.throwIfAborted()
  setLastMacDaemonForkReason(null)
  // GUI login-session watching excludes serve mode.
  if (
    process.platform !== 'darwin' ||
    !options.macosLoginSessionWatch ||
    !getAppEnvironment().isPackaged()
  ) {
    setLastMacDaemonForkReason('not-eligible')
    return { kind: 'fallback', reason: 'not-eligible' }
  }
  // Older Macs need the fork path because the helper’s Node cannot load there.
  const systemVersion = process.getSystemVersion?.()
  if (!systemVersion || compareDottedVersions(systemVersion, NODE_RUNTIME_DARWIN_MINIMUM_OS) < 0) {
    setLastMacDaemonForkReason('os-too-old')
    return { kind: 'fallback', reason: 'os-too-old' }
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
  const remainingMs = deadlineMs - BOOTSTRAP_TIMEOUT_MS - STARTUP_TIMEOUT_MS - Date.now()
  const timeoutSignal = remainingMs > 0 ? AbortSignal.timeout(remainingMs) : AbortSignal.abort()
  const prepareSignal = signal ? AbortSignal.any([timeoutSignal, signal]) : timeoutSignal
  const root = macBundle.getMacDaemonBundleRoot(options.userDataPath)
  let bundle: macBundle.MacDaemonBundle
  try {
    bundle = await macBundle.materializeMacDaemonBundle(root, prepareSignal, options.entryFileName)
  } catch (error) {
    signal?.throwIfAborted()
    return fallBackToFork(timeoutSignal.aborted ? 'deadline' : 'prepare-failed', error, deadlineMs)
  }
  signal?.throwIfAborted()
  if (!options.stagedMacHandover) {
    void bundleRetire.retireOtherMacDaemonCopies(
      root,
      bundle.directory,
      macBundle.MAC_DAEMON_COPY_PREFIX
    )
  }
  // Permit fallback only after proving this job cannot start.
  const abandon = async (
    reason: MacStableLaunchFallbackReason,
    error: unknown
  ): Promise<MacStableBundleLaunchResult> => {
    // The readiness wait already gave a never-run job its time to spawn.
    const neverRunWaitMs = reason === 'deadline' ? 0 : undefined
    if (!(await jobState.releaseMacDaemonJob(service, undefined, undefined, neverRunWaitMs))) {
      const base = errorMessage(error)
      throw new Error(`macOS launchd abandon failed (${reason}): ${base}`, { cause: error })
    }
    void bundleRetire.retireUnusedMacDaemonCopy(bundle.directory)
    return fallBackToFork(reason, error, deadlineMs)
  }

  // Old-job retirement must leave enough time for bootstrap and readiness.
  const releaseByMs = Math.min(
    Date.now() + DAEMON_SHUTDOWN_TIMEOUT_MS + 2_000,
    deadlineMs - BOOTSTRAP_TIMEOUT_MS - STARTUP_TIMEOUT_MS
  )
  const canRecoverSlot = !labelSuffix || labelSuffix.endsWith('-ho')
  const canceled = () => signal?.aborted || options.recovery?.isCanceled() === true
  if (
    !(await jobState.releaseMacDaemonJob(service, releaseByMs, canceled)) &&
    (!canRecoverSlot || !(await recoverBlockingMacDaemonJob(options, labelSuffix)))
  ) {
    // Leave unconfirmed descendants intact. A proven-retired primary can coexist with the standby slot.
    const standby = macDaemonJobLabel(options.userDataPath, PROTOCOL_VERSION, 'primary-ho')
    const blocked =
      'A macOS terminal service from an earlier launch is still registered. Restart terminals from Settings → Manage Sessions.'
    if (
      labelSuffix ||
      options.stagedMacHandover ||
      canceled() ||
      !(await discoverRetiredMacPrimary(options.runtimeDir))
    ) {
      throw new Error(blocked)
    }
    if (!(await jobState.releaseMacDaemonJob(`${domain}/${standby}`, Date.now(), canceled))) {
      throw new RetiredMacPrimaryBlockedError(blocked)
    }
    labelSuffix = 'primary-ho'
    label = standby
    service = `${domain}/${label}`
  }
  signal?.throwIfAborted()
  // Remove the plist after bootstrap because its inherited environment may contain credentials.
  const jobPath = join(bundle.directory, `launch-${options.launchNonce}.plist`)
  const removeJobFile = (): Promise<void> => rm(jobPath, { force: true }).catch(() => {})
  try {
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
    return fallBackToFork(timeoutSignal.aborted ? 'deadline' : 'prepare-failed', error, deadlineMs)
  }
  try {
    signal?.throwIfAborted()
    options.beforeSpawn?.()
  } catch (error) {
    await removeJobFile()
    throw error
  }
  // Do not inherit the preparation abort signal: interrupted bootstrap leaves job ownership unknown.
  const healthProbe = startDaemonHealthProbe({ forkEntryPath: options.entryFileName ?? '' }, false)
  const bootstrap = await runProcess({
    program: '/bin/launchctl',
    args: ['bootstrap', domain, jobPath],
    timeoutMs: BOOTSTRAP_TIMEOUT_MS,
    maxOutputBytes: 8192
  }).finally(removeJobFile)
  if (bootstrap.timedOut) {
    throw new Error('Could not start the macOS terminal service: launchctl bootstrap timed out')
  }
  if (bootstrap.code !== 0) {
    return await abandon('bootstrap-refused', new Error('launchd refused the terminal service'))
  }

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
  const readyByMs = Math.min(Date.now() + STARTUP_TIMEOUT_MS, deadlineMs - 1_000)
  let kickstarted = false
  let nextJobCheckMs = 0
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
        if (state === 'stopped' || state === 'missing') {
          return await abandon('exited-before-ready', error)
        }
        if (Date.now() >= readyByMs) {
          return await abandon('deadline', error)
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
  const owner = client.getDaemonIdentity()
  if (!owner || owner.launchNonce !== options.launchNonce) {
    noteCompetingOwner(owner)
    client.disconnect()
    // Let the fork launcher adopt the competing endpoint normally.
    if (!(await jobState.releaseMacDaemonJob(service, readyByMs))) {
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
