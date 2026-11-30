import { startOrcad } from '../host-runtime/orcad-entry'
import { dirname } from 'node:path'
import process from 'node:process'
import { resolveOrcadInstallRoot } from '../host-runtime/orcad-app-paths'
import { ORCAD_USAGE, parseArgs } from './orcad-command-arguments'
import {
  installOrcadShutdownSignals,
  type OrcadShutdownTrigger
} from '../host-lifecycle/orcad-lifecycle'
import { installOrcadProcessErrorGuards } from '../host-lifecycle/orcad-process-error-guards'
import { installOrcadStopRequestListeners } from '../host-lifecycle/managed-stop/orcad-stop-request-listener'
import { prepareOrcadManagedStop } from '../host-lifecycle/managed-stop/orcad-managed-stop-admission'
import { bindOrcadIdleShutdown } from '../host-lifecycle/idle-exit/orcad-managed-idle-exit-host'
import { configureRemoteServerUpdater } from '../../runtime/hosts/management/remote-server-updater'
import { OrcadRemoteUpdater } from '../updates/orcad-remote-updater'
import { settlePendingOrcadUpdateHealth } from '../updates/orcad-update-health'
import { detectOrcadTarballInstall } from '../../../shared/remote-runtime/orcad-distribution/orcad-tarball-layout'
import { acquireOrcadReleaseLease } from '../../../shared/remote-runtime/orcad-distribution/orcad-tarball-lock'
import { ORCA_SERVE_SUPERVISED_ENV } from '../../../shared/remote-runtime/serve-supervisor/serve-supervised-terminal-durability'

export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  const options = parseArgs(argv)
  if (options.help) {
    console.log(ORCAD_USAGE)
    return
  }
  let shutdownTrigger: OrcadShutdownTrigger | null = null
  // Capture before daemon startup consumes this one-shot marker.
  const supervised = process.env[ORCA_SERVE_SUPERVISED_ENV] === '1'
  const slotRoot = resolveOrcadInstallRoot()
  const tarballInstall = await detectOrcadTarballInstall(dirname(slotRoot))
  let releaseLease: (() => Promise<void>) | null = null
  let updater: OrcadRemoteUpdater | null = null
  if (tarballInstall) {
    releaseLease = await acquireOrcadReleaseLease(tarballInstall)
    updater = await OrcadRemoteUpdater.create({
      install: tarballInstall,
      supervised,
      requestRestart: () => shutdownTrigger?.('remote update') ?? false
    })
    const advertises = updater.canAdvertise()
    configureRemoteServerUpdater(
      updater,
      advertises ? 'supervised-headless-serve' : 'unsupported-headless-serve',
      advertises
    )
  }
  // Fire-and-forget startup work can reject before its first await completes.
  installOrcadProcessErrorGuards(() => shutdownTrigger)
  const startup = startOrcad(options)
  const requestShutdown = installOrcadShutdownSignals(async () => {
    try {
      await (await startup).stop()
    } finally {
      await releaseLease?.()
    }
  })
  shutdownTrigger = requestShutdown
  const handle = await startup
  if (tarballInstall) {
    const settled = await settlePendingOrcadUpdateHealth({
      install: tarballInstall,
      readiness: handle.readiness,
      appVersion: tarballInstall.version,
      protectedVersions: () => updater?.protectedVersions() ?? [],
      shouldContinueCleanup: () => updater?.isIdle() ?? true,
      requestFailedExit: (reason) =>
        requestShutdown(`update health check failed: ${reason}`, undefined, 1)
    })
    if (settled.outcome === 'rolled-back') {
      return
    }
  }
  // Stop requests must name the runtime/instance established by startup.
  installOrcadStopRequestListeners(() => requestShutdown('stop request'), {
    installRoot: slotRoot,
    managedStop: handle.managedStop,
    beforeManagedStop: prepareOrcadManagedStop
  })
  bindOrcadIdleShutdown(requestShutdown)
}
