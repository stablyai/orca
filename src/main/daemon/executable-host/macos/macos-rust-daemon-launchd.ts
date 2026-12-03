import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { runProcess } from '@orca/process-host'
import { LOCAL_BUILD_COMPATIBILITY_CONTRACT } from '../../../../shared/remote-runtime/orcad-distribution/local-build-compatibility-contract'
import { rm } from '../../../filesystem/asar-transparent-fs'
import { DaemonClient } from '../../transport/client/daemon-client'
import { macDaemonJobLabel } from './macos-daemon-job-label'
import {
  readMacDaemonJobState,
  releaseMacDaemonJob,
  stopMacDaemonJob
} from './macos-daemon-job-state'

const BOOTSTRAP_TIMEOUT_MS = 10_000
const STARTUP_TIMEOUT_MS = 5_000
const RELEASE_PRIOR_JOB_TIMEOUT_MS = 5_000
const JOB_CHECK_INTERVAL_MS = 100

export type MacRustDaemonLaunchdParams = {
  binPath: string
  args: string[]
  env: NodeJS.ProcessEnv
  userDataPath: string
  socketPath: string
  tokenPath: string
  launchNonce: string
  expectedLaunchNonce: string | null
}

export type MacRustDaemonLaunchdResult = {
  client: DaemonClient
  shutdown: () => Promise<void>
}

function buildMacRustDaemonLaunchJob(
  params: MacRustDaemonLaunchdParams,
  label: string
): Record<string, unknown> {
  const env: NodeJS.ProcessEnv = { ...params.env }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NODE_CHANNEL_FD
  delete env.NODE_CHANNEL_SERIALIZATION_MODE
  delete env.NODE_UNIQUE_ID
  return {
    Label: label,
    ProgramArguments: [params.binPath, ...params.args],
    EnvironmentVariables: env,
    WorkingDirectory: params.userDataPath,
    RunAtLoad: true,
    KeepAlive: false,
    AbandonProcessGroup: true,
    // Associate plist-launched jobs with Orca for Local Network access; TCC grants come from
    // `Orca Terminal Host.app` carrying Orca.app's CFBundleIdentifier and designated requirement.
    AssociatedBundleIdentifiers: [LOCAL_BUILD_COMPATIBILITY_CONTRACT.appId],
    ProcessType: 'Interactive',
    // launchd disables cloud-file downloads for jobs unless asked; shells need them like Terminal.app.
    MaterializeDatalessFiles: true,
    StandardOutPath: '/dev/null',
    StandardErrorPath: '/dev/null'
  }
}

/** Launch packaged macOS `orca-terminal-host` via launchd so it inherits TCC attribution and survives app updates. */
export async function launchMacRustDaemonViaLaunchd(
  params: MacRustDaemonLaunchdParams
): Promise<MacRustDaemonLaunchdResult | null> {
  const uid = process.getuid?.()
  if (process.platform !== 'darwin' || uid === undefined) {
    return null
  }
  // Suffix `.rust` so this job never collides with the Node daemon or lazy Node relay daemon.
  const label = `${macDaemonJobLabel(params.userDataPath)}.rust`
  const domain = `gui/${uid}`
  const service = `${domain}/${label}`

  if (!(await releaseMacDaemonJob(service, Date.now() + RELEASE_PRIOR_JOB_TIMEOUT_MS))) {
    console.warn(
      '[daemon] prior macOS Rust launchd service still registered; falling back to spawn'
    )
    return null
  }

  const jobPath = join(dirname(params.tokenPath), `launch-rust-${params.launchNonce}.plist`)
  const removeJobFile = (): Promise<void> => rm(jobPath, { force: true }).catch(() => {})
  try {
    await writeFile(jobPath, JSON.stringify(buildMacRustDaemonLaunchJob(params, label)), {
      mode: 0o600,
      flag: 'wx'
    })
    const converted = await runProcess({
      program: '/usr/bin/plutil',
      args: ['-convert', 'xml1', jobPath],
      timeoutMs: 5_000,
      maxOutputBytes: 8192
    })
    if (converted.code !== 0 || converted.timedOut) {
      await removeJobFile()
      return null
    }
  } catch (error) {
    await removeJobFile()
    console.warn(
      '[daemon] failed to prepare macOS Rust launchd plist; falling back to spawn',
      error
    )
    return null
  }

  const bootstrap = await runProcess({
    program: '/bin/launchctl',
    args: ['bootstrap', domain, jobPath],
    timeoutMs: BOOTSTRAP_TIMEOUT_MS,
    maxOutputBytes: 8192
  }).finally(removeJobFile)
  if (bootstrap.timedOut || bootstrap.code !== 0) {
    await releaseMacDaemonJob(service)
    console.warn('[daemon] launchd refused macOS Rust daemon; falling back to spawn')
    return null
  }

  const client = new DaemonClient({ socketPath: params.socketPath, tokenPath: params.tokenPath })
  const readyByMs = Date.now() + STARTUP_TIMEOUT_MS
  for (;;) {
    const remaining = Math.max(1, readyByMs - Date.now())
    try {
      await client.ensureConnectedWithin(Math.min(remaining, 500))
      break
    } catch {
      client.disconnect()
      const state = await readMacDaemonJobState(service)
      if (state === 'stopped' || state === 'missing' || Date.now() >= readyByMs) {
        await releaseMacDaemonJob(service)
        return null
      }
      await delay(JOB_CHECK_INTERVAL_MS)
    }
  }
  if (
    params.expectedLaunchNonce !== null &&
    client.getDaemonIdentity()?.launchNonce !== params.expectedLaunchNonce
  ) {
    client.disconnect()
    await stopMacDaemonJob(service)
    return null
  }
  return {
    client,
    shutdown: () => stopMacDaemonJob(service)
  }
}
