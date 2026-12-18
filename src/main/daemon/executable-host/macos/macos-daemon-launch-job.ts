import { LOCAL_BUILD_COMPATIBILITY_CONTRACT } from '../../../../shared/remote-runtime/topod-distribution/local-build-compatibility-contract'
import {
  buildDaemonScriptArgs,
  DAEMON_V8_FLAGS,
  type DaemonChildSpawnOptions
} from '../../launch/daemon-launched-child-spawn'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import type { MacDaemonBundle } from './macos-daemon-bundle'
import type { MacRecoveryApproval } from './macos-retired-daemon-recovery'

export type MacDaemonLaunchOptions = Omit<
  DaemonChildSpawnOptions,
  'forkEntryPath' | 'relocatedExecPath'
> & {
  runtimeDir: string
  recovery?: MacRecoveryApproval
  macLaunchdLabelSuffix?: string
  stagedMacHandover?: boolean
  entryFileName?: 'daemon-entry.js' | 'daemon-relay-entry.js'
  onLiveOwnerObserved?: (owner: DaemonEndpointIdentity) => void
}

export function buildMacDaemonLaunchJob(
  options: MacDaemonLaunchOptions,
  bundle: MacDaemonBundle,
  label: string
): Record<string, unknown> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    TOPO_USER_DATA_PATH: options.userDataPath,
    TOPO_PROVIDER_HOST: '1'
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
    // Associate plist-launched jobs with Topo for Local Network access.
    AssociatedBundleIdentifiers: [LOCAL_BUILD_COMPATIBILITY_CONTRACT.appId],
    ProcessType: 'Interactive',
    // launchd disables cloud-file downloads for jobs unless asked; shells need them like Terminal.app.
    MaterializeDatalessFiles: true,
    StandardOutPath: '/dev/null',
    StandardErrorPath: '/dev/null'
  }
}
