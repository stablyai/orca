import {
  registerDesktopDaemonRetry,
  reportDaemonError,
  withManualRetry
} from './desktop-daemon-retry'
import { hasInProcessTerminalSessions } from '../../providers/pty/kill-all'
import {
  getHostDaemonLaunchSignal,
  isHostQuitPending,
  isHostStoppingOrShuttingDown
} from '../../host/host-shutdown-state'
import {
  getDaemonLifecycleEpoch,
  getDaemonProvider,
  type DeferredDaemonInitContext
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import { RetiredMacPrimaryBlockedError } from '../../daemon/executable-host/macos/macos-retired-primary'
import { initDaemonPtyProvider } from '../../daemon/providers/lifecycle/daemon-provider-init'
import { repairExistingDaemonHistoryDirPermissions } from '../../daemon/launch/daemon-launch-paths'
import type { DaemonLaunchPolicy } from '../../daemon/launch/daemon-spawner-types'
import { resolveTerminalSpawnAdmissionMode } from '../../daemon/admission/terminal-spawn-admission-mode'

export type DesktopDaemonLaunch = Partial<DeferredDaemonInitContext> & {
  signal: AbortSignal
  lazy: boolean
}

export function startDesktopDaemonProvider(
  options: DesktopDaemonLaunch,
  policy: DaemonLaunchPolicy
): Promise<void> {
  return initDaemonPtyProvider(options.signal, {
    ...policy,
    // Desktop and serve share one per-machine restore budget.
    spawnAdmission: resolveTerminalSpawnAdmissionMode(),
    manualRestart: options.manualRestart,
    onDemand: options.lazy,
    restartOwner: options.restartOwner,
    shouldInstall: options.shouldInstall,
    shouldKillOnAbort: options.shouldKillOnAbort,
    onCommitted: options.lazy ? options.onCommitted : undefined,
    onOnlyOlderDaemonsAdopted: options.lazy ? undefined : reportDaemonError
  })
}

export function desktopDaemonStartup(
  start: (options: DesktopDaemonLaunch) => Promise<void>,
  shouldDefer: () => Promise<boolean>,
  initializeProviderScope: () => void
): (signal: AbortSignal) => Promise<void> {
  return withManualRetry(start, async (signal) => {
    const startupEpoch = getDaemonLifecycleEpoch()
    const launchSignal = getHostDaemonLaunchSignal()
    const deferStartup = await shouldDefer()
    const armDeferredStartup = () => registerDesktopDaemonRetry(start, deferStartup)
    const eligible = (): boolean =>
      !signal.aborted &&
      startupEpoch === getDaemonLifecycleEpoch() &&
      !getDaemonProvider() &&
      !hasInProcessTerminalSessions()
    const shouldInstall = (): boolean => {
      if (!eligible()) {
        return false
      }
      if (isHostQuitPending() || launchSignal.aborted) {
        // A veto or a changed uninstall plan restores admission. Commit drops the initializer.
        armDeferredStartup()
        return false
      }
      return !isHostStoppingOrShuttingDown()
    }
    if (!shouldInstall()) {
      return
    }
    if (deferStartup) {
      initializeProviderScope()
      void repairExistingDaemonHistoryDirPermissions()
      armDeferredStartup()
      return
    }
    try {
      await start({ signal, lazy: false, shouldInstall })
    } catch (error) {
      if (error instanceof RetiredMacPrimaryBlockedError && eligible()) {
        armDeferredStartup()
        throw error
      }
      // An aborted launcher may reject before it reaches the next installation check.
      if (!launchSignal.aborted || !eligible()) {
        throw error
      }
      armDeferredStartup()
    }
  })
}
