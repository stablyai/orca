import { classifyError } from '../../telemetry/classify-error'
import { track } from '../../telemetry/client'
import { hasInProcessTerminalSessions } from '../../providers/pty/kill-all'
import { isHostStoppingOrShuttingDown } from '../../host/host-shutdown-state'
import {
  getDaemonLifecycleEpoch,
  getDaemonProvider,
  registerDeferredDaemonProviderInitializer,
  type DeferredDaemonInitContext
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import { errorMessage } from '../../../shared/errors/error-message'

export function reportDaemonError(error: unknown): void {
  const reason = errorMessage(error)
  console.error(
    `[daemon] STARTUP FAILED — falling back to local PTYs; terminals will not persist across quit. Reason: ${reason}`
  )
  track('daemon_start_failed', classifyError(error))
}

type StartDesktopDaemon = (context: DeferredDaemonInitContext & { lazy: boolean }) => Promise<void>

export function registerDesktopDaemonRetry(
  start: StartDesktopDaemon,
  deferred: boolean,
  failedLaunch?: Promise<unknown>
): void {
  registerDeferredDaemonProviderInitializer(
    async (ctx) => {
      try {
        await start({
          ...ctx,
          lazy: deferred || ctx.manualRestart,
          // A manual restart ends local terminals itself, once the daemon has started.
          shouldInstall: () =>
            ctx.shouldInstall() && (ctx.manualRestart || !hasInProcessTerminalSessions())
        })
      } catch (error) {
        if (!ctx.signal.aborted) {
          reportDaemonError(error)
        }
        throw error
      }
    },
    { onTimeout: reportDaemonError, failedLaunch }
  )
}

/** Lets Restart daemon recover from a startup launch that failed or was timed out. */
export function withManualRetry(
  start: StartDesktopDaemon,
  launch: (signal: AbortSignal) => Promise<void>
): (signal: AbortSignal) => Promise<void> {
  return async (signal) => {
    const epoch = getDaemonLifecycleEpoch()
    const launched = launch(signal)
    // A quit, or a retry the launch registered itself, has moved the epoch.
    const armRetry = (): void => {
      if (
        epoch === getDaemonLifecycleEpoch() &&
        !getDaemonProvider() &&
        !isHostStoppingOrShuttingDown()
      ) {
        registerDesktopDaemonRetry(start, false, launched)
      }
    }
    signal.addEventListener('abort', armRetry, { once: true })
    try {
      await launched
    } catch (error) {
      armRetry()
      throw error
    } finally {
      signal.removeEventListener('abort', armRetry)
    }
  }
}
