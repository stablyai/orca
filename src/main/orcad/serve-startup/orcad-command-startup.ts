import { startOrcad } from '../host-runtime/orcad-entry'
import process from 'node:process'
import { ORCAD_MANAGED_ACTIVATION_ROOT_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-managed-launch-env'
import { ORCA_SERVE_SUPERVISED_ENV } from '../../../shared/remote-runtime/serve-supervisor/serve-supervised-terminal-durability'
import { errorMessage } from '../../../shared/errors/error-message'
import { resolveOrcadInstallRoot, resolveUserDataPath } from '../host-runtime/orcad-app-paths'
import { configureOrcadRemoteUpdaterForLaunch } from '../updates/orcad-remote-updater-eligibility'
import { ORCAD_USAGE, parseArgs } from './orcad-command-arguments'
import {
  installOrcadShutdownSignals,
  type OrcadShutdownTrigger
} from '../host-lifecycle/orcad-lifecycle'
import { installOrcadProcessErrorGuards } from '../host-lifecycle/orcad-process-error-guards'
import { ORCAD_MANAGED_STOP_PREPARE_DEADLINE_MS } from '../host-lifecycle/managed-stop/orcad-stop-deadlines'
import { isHostShuttingDown } from '../../host/host-shutdown-state'
import { stopOrcadAfterStartup } from '../host-lifecycle/orcad-stop-after-startup'
import { takeOrcadSupervisorChannel } from '../host-lifecycle/orcad-supervisor-channel'

export type OrcadLaunch = {
  /** A supervisor that performs cutovers holds this server's IPC channel. */
  supervisorOwned: boolean
  installRoot: string
  getShutdownTrigger: () => OrcadShutdownTrigger | null
}

const defaultBeforeStart = (launch: OrcadLaunch): Promise<unknown> =>
  configureOrcadRemoteUpdaterForLaunch(
    {
      platform: process.platform,
      arch: process.arch,
      supervisorOwned: launch.supervisorOwned,
      supervised: process.env[ORCA_SERVE_SUPERVISED_ENV] === '1',
      managed: Boolean(process.env[ORCAD_MANAGED_ACTIVATION_ROOT_ENV])
    },
    {
      userDataPath: resolveUserDataPath(),
      installRoot: launch.installRoot,
      getShutdownTrigger: launch.getShutdownTrigger
    }
  )

let beforeStart: ((launch: OrcadLaunch) => Promise<unknown>) | null = defaultBeforeStart

/** Runs once before the runtime starts, so RPC never serves without it. */
export function setOrcadBeforeStartHook(hook: typeof beforeStart): void {
  beforeStart = hook
}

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
    console.error(`orcad: ${errorMessage(error)}`)
    process.exit(1)
  })
  const installRoot = resolveOrcadInstallRoot()
  let shutdownTrigger: OrcadShutdownTrigger | null = null
  await beforeStart?.({
    supervisorOwned: supervisor.owned,
    installRoot,
    getShutdownTrigger: () => shutdownTrigger
  }).catch((error: unknown) => {
    console.warn('[orcad] A launch hook failed; starting without it', error)
  })
  // Fire-and-forget startup work can reject before its first await completes.
  installOrcadProcessErrorGuards(() => shutdownTrigger)
  const startup = startOrcad(options)
  const requestShutdown = installOrcadShutdownSignals(() => stopOrcadAfterStartup(startup))
  shutdownTrigger = requestShutdown
  const handle = await startup
  const [
    { installOrcadStopRequestListeners },
    { prepareOrcadManagedStop },
    { bindOrcadIdleShutdown }
  ] = await Promise.all([
    import('../host-lifecycle/managed-stop/orcad-stop-request-listener'),
    import('../host-lifecycle/managed-stop/orcad-managed-stop-admission'),
    import('../host-lifecycle/idle-exit/orcad-managed-idle-exit-host')
  ])
  if (isHostShuttingDown()) {
    return
  }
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
