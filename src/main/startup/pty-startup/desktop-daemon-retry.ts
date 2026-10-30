import { classifyError } from '../../telemetry/classify-error'
import { track } from '../../telemetry/client'
import { hasInProcessTerminalSessions } from '../../providers/pty/kill-all'
import {
  registerDeferredDaemonProviderInitializer,
  type DeferredDaemonInitContext
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import { errorMessage } from '../../../shared/errors/error-message'
import { noteDaemonStartupFallback } from '../../daemon/daemon-startup-fallback'

export function reportDaemonError(error: unknown): void {
  noteDaemonStartupFallback()
  const reason = errorMessage(error)
  console.error(
    `[daemon] STARTUP FAILED — falling back to local PTYs; terminals will not persist across quit. Reason: ${reason}`
  )
  track('daemon_start_failed', classifyError(error))
}

export function registerDesktopDaemonRetry(
  start: (context: DeferredDaemonInitContext & { lazy: boolean }) => Promise<void>,
  deferred: boolean
): void {
  registerDeferredDaemonProviderInitializer(
    async (ctx) => {
      try {
        await start({
          ...ctx,
          lazy: deferred || ctx.manualRestart,
          shouldInstall: () => ctx.shouldInstall() && !hasInProcessTerminalSessions()
        })
      } catch (error) {
        if (!ctx.signal.aborted) {
          reportDaemonError(error)
        }
        throw error
      }
    },
    { onTimeout: reportDaemonError }
  )
}
