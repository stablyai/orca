import { dirname, join } from 'node:path'
import {
  ORCA_APP_RESOURCES_PATH_ENV,
  ORCA_DESKTOP_BUN_AOT_RUNTIME_ENV
} from '#shared/runtime/desktop-bun-aot-runtime'
import { LOCAL_BUILD_COMPATIBILITY_CONTRACT } from '#shared/remote-runtime/orcad-distribution/local-build-compatibility-contract'
import { MAC_BUN_DAEMON_MEMORY_ENV } from '../../launch/daemon-aot-runtime-relocation'
import {
  buildDaemonScriptArgs,
  type DaemonChildSpawnOptions
} from '../../launch/daemon-launched-child-spawn'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import type { MacDaemonBundle } from './macos-daemon-bundle'
import type { ReleasedMacDaemonJob } from './macos-daemon-job-state'
import type { MacRecoveryApproval } from './macos-retired-daemon-recovery'

/** Filled in during a launch, for telemetry. */
export type MacDaemonStartTrace = {
  runtime: 'node' | 'bun' | 'node_after_bun'
  /** Whether Node's checked copy was there before the launch; absent when only Bun ran. */
  nodeCopy?: 'ready' | 'made' | 'unfinished'
}

export type MacDaemonLaunchOptions = Omit<
  DaemonChildSpawnOptions,
  'forkEntryPath' | 'relocatedExecPath'
> & {
  runtimeDir: string
  recovery?: MacRecoveryApproval
  onProgress?: (stage: string) => void
  macLaunchdLabelSuffix?: string
  stagedMacHandover?: boolean
  entryFileName?: 'daemon-entry.js' | 'daemon-relay-entry.js'
  onLiveOwnerObserved?: (owner: DaemonEndpointIdentity) => void
  trace?: MacDaemonStartTrace
  /** Called once, with the job whose label this launch takes. */
  onPreviousJob?: (job: ReleasedMacDaemonJob) => void
}

export function buildMacDaemonLaunchJob(
  options: MacDaemonLaunchOptions,
  bundle: MacDaemonBundle,
  label: string
): Record<string, unknown> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ORCA_USER_DATA_PATH: options.userDataPath,
    ORCA_PROVIDER_HOST: '1'
  }
  // Neither runtime uses Electron’s Node-mode switch or inherited IPC descriptors.
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NODE_CHANNEL_FD
  delete env.NODE_CHANNEL_SERIALIZATION_MODE
  delete env.NODE_UNIQUE_ID
  if (bundle.runtime === 'bun-jit') {
    // The copy, never the installed app: an update replaces that while this daemon still runs.
    const resources = join(dirname(bundle.execPath), '..', 'Resources')
    env[ORCA_APP_RESOURCES_PATH_ENV] = resources
    env.ORCA_TERMINAL_HOST_BIN = join(dirname(bundle.execPath), 'orca-terminal-host')
    Object.assign(env, MAC_BUN_DAEMON_MEMORY_ENV)
    delete env.BUN_BE_BUN
    delete env[ORCA_DESKTOP_BUN_AOT_RUNTIME_ENV]
  }
  return {
    Label: label,
    ProgramArguments: [
      bundle.execPath,
      ...bundle.entryArgs,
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
