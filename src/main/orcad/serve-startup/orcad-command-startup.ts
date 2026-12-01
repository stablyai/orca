import { join } from 'node:path'
import process from 'node:process'
import { startOrcad } from '../host-runtime/orcad-entry'
import { resolveOrcadInstallRoot, resolveUserDataPath } from '../host-runtime/orcad-app-paths'
import { ORCAD_USAGE, parseArgs } from './orcad-command-arguments'
import {
  installOrcadShutdownSignals,
  type OrcadShutdownTrigger
} from '../host-lifecycle/orcad-lifecycle'
import { installOrcadProcessErrorGuards } from '../host-lifecycle/orcad-process-error-guards'
import { installOrcadStopRequestListeners } from '../host-lifecycle/managed-stop/orcad-stop-request-listener'
import { prepareOrcadManagedStop } from '../host-lifecycle/managed-stop/orcad-managed-stop-admission'
import { ORCAD_MANAGED_STOP_PREPARE_DEADLINE_MS } from '../host-lifecycle/managed-stop/orcad-stop-deadlines'
import { bindOrcadIdleShutdown } from '../host-lifecycle/idle-exit/orcad-managed-idle-exit-host'
import { ORCA_SERVE_SUPERVISED_ENV } from '../../../shared/remote-runtime/serve-supervisor/serve-supervised-terminal-durability'
import { ORCAD_MANAGED_ACTIVATION_ROOT_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-managed-launch-env'
import { ORCA_SERVE_APPIMAGE_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import {
  initOrcadHeldFenceTokenFile,
  ORCAD_HELD_FENCE_TOKENS_FILE_NAME
} from '../../managed-server/activation/orcad-held-fence-tokens'
import {
  configureOrcadRemoteUpdater,
  notifySupervisorOrcadReady
} from '../updates/orcad-remote-updater'

export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  const options = parseArgs(argv)
  if (options.help) {
    console.log(ORCAD_USAGE)
    return
  }
  // Capture before startOrcad -> takeOrcadServeSupervision deletes ORCA_SERVE_SUPERVISED.
  const supervised = process.env[ORCA_SERVE_SUPERVISED_ENV] === '1'
  const managedActivationRoot = Boolean(process.env[ORCAD_MANAGED_ACTIVATION_ROOT_ENV])
  const appImagePath = Boolean(process.env[ORCA_SERVE_APPIMAGE_ENV])
  const userDataPath = resolveUserDataPath()
  const installRoot = resolveOrcadInstallRoot()
  initOrcadHeldFenceTokenFile(join(userDataPath, ORCAD_HELD_FENCE_TOKENS_FILE_NAME))

  let shutdownTrigger: OrcadShutdownTrigger | null = null
  // Configure before RPC starts so initial status.get and updater.getStatus see updater support and rollback errors.
  const updater = await configureOrcadRemoteUpdater({
    userDataPath,
    installRoot,
    supervised,
    managedActivationRoot,
    appImagePath,
    getShutdownTrigger: () => shutdownTrigger
  })
  // Fire-and-forget startup work can reject before its first await completes.
  installOrcadProcessErrorGuards(() => shutdownTrigger)
  const startup = startOrcad(options)
  const requestShutdown = installOrcadShutdownSignals(async () => (await startup).stop())
  shutdownTrigger = requestShutdown
  const handle = await startup
  notifySupervisorOrcadReady(handle.readiness)
  // Only the profile-lock owner sweeps stale staging dirs and unpinned slots.
  void updater.sweepUnpinnedArtifacts()
  // Stop requests must name the runtime/instance established by startup.
  installOrcadStopRequestListeners(
    (managedStop) =>
      requestShutdown(
        'stop request',
        undefined,
        0,
        managedStop
          ? {
              run: (signal) =>
                prepareOrcadManagedStop(managedStop, undefined, undefined, undefined, signal),
              deadlineMs: ORCAD_MANAGED_STOP_PREPARE_DEADLINE_MS
            }
          : undefined
      ),
    {
      installRoot,
      managedStop: handle.managedStop
    }
  )
  bindOrcadIdleShutdown(requestShutdown)
}
