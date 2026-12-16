import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { LOCAL_BUILD_COMPATIBILITY_CONTRACT } from '../../../../shared/remote-runtime/orcad-distribution/local-build-compatibility-contract'
import { NODE_RUNTIME_DARWIN_MINIMUM_OS } from '../../../../shared/node-runtime/node-runtime-pin'
import { runProcess } from '@orca/process-host'
import { rm } from '../../../filesystem/asar-transparent-fs'
import { compareDottedVersions } from '../../../orcad/native-runtime/native-host-abi'
import { DaemonClient } from '../../transport/client/daemon-client'
import {
  DaemonEndpointOwnershipError,
  holdDaemonAdoptionLease
} from '../../launch/daemon-endpoint-adoption'
import {
  buildDaemonScriptArgs,
  DAEMON_V8_FLAGS,
  type DaemonChildSpawnOptions
} from '../../launch/daemon-launched-child-spawn'
import { macDaemonJobLabel } from './macos-daemon-job-label'
import { setLastMacDaemonForkReason, type MacDaemonForkReason } from './macos-daemon-fork-reason'
import type { DaemonProcessHandle } from '../../launch/daemon-spawner'
import { DAEMON_SHUTDOWN_TIMEOUT_MS } from '../../launch/daemon-shutdown-deadline'
import {
  getMacDaemonBundleRoot,
  MAC_DAEMON_COPY_PREFIX,
  materializeMacDaemonBundle,
  type MacDaemonBundle
} from './macos-daemon-bundle'
import {
  retireOtherMacDaemonCopies,
  retireUnusedMacDaemonCopy
} from './macos-daemon-bundle-retirement'
import {
  pickStagedMacDaemonLabelSuffix,
  releaseMacDaemonJob,
  readMacDaemonStartupJobState,
  stopMacDaemonJob
} from './macos-daemon-job-state'
import { recoverRetiredMacDaemonJob } from './macos-retired-daemon-recovery'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import { startBunAotHelperHealthProbe } from '../../../runtime/bun-aot-runtime-health'

type MacDaemonLaunchOptions = Omit<
  DaemonChildSpawnOptions,
  'forkEntryPath' | 'relocatedExecPath'
> & {
  runtimeDir: string
  macLaunchdLabelSuffix?: string
  stagedMacHandover?: boolean
  entryFileName?: 'daemon-entry.js' | 'daemon-relay-entry.js'
}

export type MacStableLaunchFallbackReason =
  | 'prepare-failed'
  | 'deadline'
  | 'bootstrap-refused'
  | 'exited-before-ready'
  | 'endpoint-taken'

const BOOTSTRAP_TIMEOUT_MS = 10_000
const STARTUP_TIMEOUT_MS = 15_000
const JOB_CHECK_INTERVAL_MS = 250

function buildMacDaemonLaunchJob(
  options: MacDaemonLaunchOptions,
  bundle: MacDaemonBundle,
  label: string
): Record<string, unknown> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ORCA_USER_DATA_PATH: options.userDataPath,
    ORCA_PROVIDER_HOST: '1'
  }
  // Plain Node does not use Electron’s Node-mode switch or inherited IPC descriptors.
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NODE_CHANNEL_FD
  delete env.NODE_CHANNEL_SERIALIZATION_MODE
  delete env.NODE_UNIQUE_ID
  return {
    Label: label,
    ProgramArguments: [
      bundle.execPath,
      ...DAEMON_V8_FLAGS,
      bundle.entryPath,
      ...buildDaemonScriptArgs(options, bundle.execPath)
    ],
    EnvironmentVariables: env,
    WorkingDirectory: options.userDataPath,
    RunAtLoad: true,
    KeepAlive: false,
    AbandonProcessGroup: true,
    // Associate plist-launched jobs with Orca for Local Network access.
    AssociatedBundleIdentifiers: [LOCAL_BUILD_COMPATIBILITY_CONTRACT.appId],
    ProcessType: 'Interactive',
    // launchd disables cloud-file downloads for jobs unless asked; shells need them like Terminal.app.
    MaterializeDatalessFiles: true,
    StandardOutPath: '/dev/null',
    StandardErrorPath: '/dev/null'
  }
}

export type MacStableBundleLaunchResult =
  | { kind: 'launched'; handle: DaemonProcessHandle }
  | { kind: 'fallback'; reason: MacDaemonForkReason }

/** Permit fork fallback only before the handoff deadline. */
function fallBackToFork(
  reason: MacStableLaunchFallbackReason,
  error: unknown,
  deadlineMs: number
): MacStableBundleLaunchResult {
  if (Date.now() > deadlineMs) {
    const base = error instanceof Error ? error.message : String(error)
    throw new Error(`macOS launchd fallback failed (${reason}): ${base}`, { cause: error })
  }
  setLastMacDaemonForkReason(reason)
  console.warn(
    `[daemon] macOS terminal host fallback reason=${reason}; forking from the app`,
    error
  )
  return { kind: 'fallback', reason }
}

/** Recover a verified retired service whose occupied label blocks every new launch. */
async function recoverBlockingMacDaemonJob(
  options: MacDaemonLaunchOptions,
  labelSuffix?: string
): Promise<boolean> {
  try {
    return await recoverRetiredMacDaemonJob(
      options.userDataPath,
      options.runtimeDir,
      PROTOCOL_VERSION,
      labelSuffix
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
    const picked = await pickStagedMacDaemonLabelSuffix(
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
  const label = macDaemonJobLabel(options.userDataPath, PROTOCOL_VERSION, labelSuffix)
  const domain = `gui/${process.getuid?.()}`
  const service = `${domain}/${label}`
  // Reserve time after preparation for bootstrap and readiness.
  const remainingMs = deadlineMs - BOOTSTRAP_TIMEOUT_MS - STARTUP_TIMEOUT_MS - Date.now()
  const timeoutSignal = remainingMs > 0 ? AbortSignal.timeout(remainingMs) : AbortSignal.abort()
  const prepareSignal = signal ? AbortSignal.any([timeoutSignal, signal]) : timeoutSignal
  const root = getMacDaemonBundleRoot(options.userDataPath)
  let bundle: MacDaemonBundle
  try {
    bundle = await materializeMacDaemonBundle(root, prepareSignal, options.entryFileName)
  } catch (error) {
    signal?.throwIfAborted()
    return fallBackToFork(timeoutSignal.aborted ? 'deadline' : 'prepare-failed', error, deadlineMs)
  }
  signal?.throwIfAborted()
  if (!options.stagedMacHandover) {
    void retireOtherMacDaemonCopies(root, bundle.directory, MAC_DAEMON_COPY_PREFIX)
  }
  // Permit fallback only after proving this job cannot start.
  const abandon = async (
    reason: MacStableLaunchFallbackReason,
    error: unknown
  ): Promise<MacStableBundleLaunchResult> => {
    if (!(await releaseMacDaemonJob(service))) {
      const base = error instanceof Error ? error.message : String(error)
      throw new Error(`macOS launchd abandon failed (${reason}): ${base}`, { cause: error })
    }
    void retireUnusedMacDaemonCopy(bundle.directory)
    return fallBackToFork(reason, error, deadlineMs)
  }

  // Old-job retirement must leave enough time for bootstrap and readiness.
  const releaseByMs = Math.min(
    Date.now() + DAEMON_SHUTDOWN_TIMEOUT_MS + 2_000,
    deadlineMs - BOOTSTRAP_TIMEOUT_MS - STARTUP_TIMEOUT_MS
  )
  const canRecoverSlot = !labelSuffix || labelSuffix.endsWith('-ho')
  if (
    !(await releaseMacDaemonJob(service, releaseByMs)) &&
    (!canRecoverSlot || !(await recoverBlockingMacDaemonJob(options, labelSuffix)))
  ) {
    throw new Error(
      'A macOS terminal service from an earlier launch is still registered. Restart terminals from Settings → Manage Sessions.'
    )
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
  if (signal?.aborted) {
    await removeJobFile()
    signal.throwIfAborted()
  }
  // Do not inherit the preparation abort signal: interrupted bootstrap leaves job ownership unknown.
  const healthProbe = startBunAotHelperHealthProbe('daemon', false)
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

  const client = new DaemonClient({ socketPath: options.socketPath, tokenPath: options.tokenPath })
  // Clamp readiness polling inside deadlineMs (leaving 1 s margin for abandon's releaseMacDaemonJob).
  const readyByMs = Math.min(Date.now() + STARTUP_TIMEOUT_MS, deadlineMs - 1_000)
  for (;;) {
    try {
      if (Date.now() >= readyByMs) {
        throw new Error('Timed out waiting for macOS terminal service before handoff deadline')
      }
      await client.ensureConnectedWithin(Math.max(1, readyByMs - Date.now()))
      break
    } catch (error) {
      client.disconnect()
      // A helper refused at exec cannot answer; fall back once its job stops or readiness times out.
      const state = await readMacDaemonStartupJobState(service)
      if (state === 'stopped' || state === 'missing') {
        return await abandon('exited-before-ready', error)
      }
      if (Date.now() >= readyByMs) {
        return await abandon('deadline', error)
      }
      await delay(Math.max(1, Math.min(JOB_CHECK_INTERVAL_MS, readyByMs - Date.now())))
    }
  }
  if (client.getDaemonIdentity()?.launchNonce !== options.launchNonce) {
    client.disconnect()
    // Let the fork launcher adopt the competing endpoint normally.
    await stopMacDaemonJob(service)
    const error = new DaemonEndpointOwnershipError('Another daemon owns the terminal endpoint')
    return fallBackToFork('endpoint-taken', error, deadlineMs)
  }
  healthProbe.markReady(client.getDaemonIdentity()?.pid)
  return {
    kind: 'launched',
    handle: await holdDaemonAdoptionLease(
      { launchNonce: options.launchNonce, shutdown: () => stopMacDaemonJob(service) },
      {
        socketPath: options.socketPath,
        tokenPath: options.tokenPath,
        pidPath: options.pidPath,
        connectedClient: client
      }
    )
  }
}
