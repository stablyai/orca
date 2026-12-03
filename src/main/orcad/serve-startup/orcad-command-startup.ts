import { startOrcad } from '../host-runtime/orcad-entry'
import process from 'node:process'
import { resolveOrcadInstallRoot } from '../host-runtime/orcad-app-paths'
import { ORCAD_USAGE, parseArgs, takeSystemdWebSocketFd } from './orcad-command-arguments'
import {
  installOrcadShutdownSignals,
  type OrcadShutdownTrigger
} from '../host-lifecycle/orcad-lifecycle'
import { installOrcadProcessErrorGuards } from '../host-lifecycle/orcad-process-error-guards'
import { installOrcadStopRequestListeners } from '../host-lifecycle/managed-stop/orcad-stop-request-listener'
import { prepareOrcadManagedStop } from '../host-lifecycle/managed-stop/orcad-managed-stop-admission'
import { ORCAD_MANAGED_STOP_PREPARE_DEADLINE_MS } from '../host-lifecycle/managed-stop/orcad-stop-deadlines'
import {
  abortOrcadCandidateCommit,
  takeOrcadSupervisorChannel
} from '../host-lifecycle/orcad-supervisor-channel'
import { bindOrcadIdleShutdown } from '../host-lifecycle/idle-exit/orcad-managed-idle-exit-host'

export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  const { help, systemdSocket, ...options } = parseArgs(argv)
  if (help) {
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
  if (systemdSocket) {
    options.inheritedWebSocketFd = takeSystemdWebSocketFd(
      process.env,
      process.pid,
      process.platform
    )
  }
  let shutdownTrigger: OrcadShutdownTrigger | null = null
  // Fire-and-forget startup work can reject before its first await completes.
  installOrcadProcessErrorGuards(() => shutdownTrigger)
  const startup = startOrcad(options)
  const requestShutdown = installOrcadShutdownSignals(async () => {
    // An uncommitted candidate would otherwise hold startup, and so this stop, until the deadline.
    abortOrcadCandidateCommit('stop requested')
    return (await startup).stop()
  })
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
      installRoot: resolveOrcadInstallRoot(),
      managedStop: handle.managedStop
    }
  )
  bindOrcadIdleShutdown(requestShutdown)
}
