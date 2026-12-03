import { startOrcad } from '../host-runtime/orcad-entry'
import process from 'node:process'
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
import { stopOrcadAfterStartup } from '../host-lifecycle/orcad-stop-after-startup'
import { takeOrcadSupervisorChannel } from '../host-lifecycle/orcad-supervisor-channel'
import { bindOrcadIdleShutdown } from '../host-lifecycle/idle-exit/orcad-managed-idle-exit-host'
import { ORCAD_MANAGED_ACTIVATION_ROOT_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-managed-launch-env'
import { ORCA_SERVE_APPIMAGE_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'

export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  const options = parseArgs(argv)
  if (options.help) {
    console.log(ORCAD_USAGE)
    return
  }
  // A supervised child must be stoppable by its supervisor before it can take the profile.
  const supervisor = takeOrcadSupervisorChannel()
  if (supervisor.owned && !process.connected) {
    console.error('orcad: the supervisor is already gone; not starting')
    process.exit(1)
  }
  await supervisor.armed().catch((error: unknown) => {
    console.error(`orcad: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  })
  const installRoot = resolveOrcadInstallRoot()
  let shutdownTrigger: OrcadShutdownTrigger | null = null
  // Only a supervisor that holds this channel performs cutovers; every other launch loads no updater code.
  if (supervisor.owned && process.platform === 'linux') {
    // Before RPC starts, so the first status read already carries a failed install's notice.
    await import('../updates/orcad-remote-updater-eligibility')
      .then(({ configureOrcadRemoteUpdaterForLaunch }) =>
        configureOrcadRemoteUpdaterForLaunch(
          {
            platform: process.platform,
            arch: process.arch,
            supervisorOwned: supervisor.owned,
            managed: Boolean(process.env[ORCAD_MANAGED_ACTIVATION_ROOT_ENV]),
            appImage: Boolean(process.env[ORCA_SERVE_APPIMAGE_ENV])
          },
          {
            userDataPath: resolveUserDataPath(),
            installRoot,
            getShutdownTrigger: () => shutdownTrigger
          }
        )
      )
      .catch((error: unknown) => {
        console.warn('[orcad] Automatic updates are unavailable for this launch', error)
      })
  }
  // Fire-and-forget startup work can reject before its first await completes.
  installOrcadProcessErrorGuards(() => shutdownTrigger)
  const startup = startOrcad(options)
  const requestShutdown = installOrcadShutdownSignals(() => stopOrcadAfterStartup(startup))
  shutdownTrigger = requestShutdown
  const handle = await startup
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
