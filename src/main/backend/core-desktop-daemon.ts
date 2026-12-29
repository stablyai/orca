import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
import { LOCAL_PTY_STARTUP_FAIL_OPEN_TIMEOUT_MS } from '../daemon/launch/local-pty-startup-timeout'
import { inspectRecordedRetainedCodexPanes } from '../codex/configuration/homes/codex-retained-pane-inspection'
import {
  disconnectDaemon,
  getDaemonProvider
} from '../daemon/providers/lifecycle/daemon-provider-state'
import { initializeDesktopProviderScope } from '../startup/pty-startup/daemon-provider-relay-binding'
import {
  hasDesktopDaemon,
  shouldDeferDesktopDaemonStartup
} from '../startup/pty-startup/daemon-startup-probes'
import {
  desktopDaemonStartup,
  startDesktopDaemonProvider
} from '../startup/pty-startup/desktop-daemon-startup'
import { reportDaemonError } from '../startup/pty-startup/desktop-daemon-retry'
import { startFirstWindowStartupServices } from '../startup/pty-startup/first-window-startup-services'
import type { Store } from '../persistence/loading-store/store'
import type { createOrcadStartupTiming } from '../orcad/diagnostics/orcad-startup-timing'
import type { BackendCoreHost } from './core-runtime'
import type { BackendServiceCleanup } from './service-composition'

export function prepareDesktopDaemon(
  host: BackendCoreHost,
  loginEnvironment: Promise<unknown>,
  timed: ReturnType<typeof createOrcadStartupTiming>['time'],
  registerCleanup: (cleanup: BackendServiceCleanup) => void
) {
  const profile = Promise.withResolvers<Store | null>()
  const hooks = Promise.withResolvers<void>()
  const { helperRuntime, elevatedTerminalRestart, onProgress } = host
  const initializeScope = () => {
    if (!process.versions.bun) {
      initializeDesktopProviderScope()
    }
  }
  const launch = desktopDaemonStartup(
    async (options) => {
      try {
        await startDesktopDaemonProvider(options, {
          beforeDaemonSpawn: helperRuntime?.beforeDaemonSpawn,
          macosLoginSessionWatch: helperRuntime?.macosLoginSessionWatch,
          onMacDaemonProgress:
            helperRuntime?.macosLoginSessionWatch && !options.lazy ? onProgress : undefined
        })
      } finally {
        initializeScope()
      }
    },
    async () => {
      await loginEnvironment
      // The development Bun relay can only use a provider installed at startup.
      if (process.versions.bun || elevatedTerminalRestart || (await hasDesktopDaemon())) {
        return false
      }
      const store = await profile.promise
      return shouldDeferDesktopDaemonStartup({
        isServeMode: false,
        store,
        hasRetainedCodexPane: (await inspectRecordedRetainedCodexPanes()).hasAnyRetainedCodexPane
      })
    },
    initializeScope
  )
  const services = startFirstWindowStartupServices({
    startDaemonPtyProvider: (signal) => timed('daemon', () => launch(signal)),
    startAgentHookServer: () => hooks.promise,
    // An early adoption can fail before the profile installs the telemetry client.
    onDaemonError: (error) => void profile.promise.then(() => reportDaemonError(error)),
    onAgentHookServerError: (error) =>
      console.error('[agent-hooks] Failed to start local hook server:', error)
  })
  registerCleanup(async () => {
    profile.resolve(null)
    hooks.resolve()
    await disconnectDaemon()
  })
  return {
    ...services,
    profileReady: profile.resolve,
    startHooks: (start: () => Promise<void>) => {
      hooks.resolve(Promise.resolve().then(start))
      return Promise.resolve()
    },
    async beforeRestore() {
      if (elevatedTerminalRestart || !host.windowRestoresTerminals) {
        await timed('daemon-wait', async () => {
          // Only a restoring core or elevation waits past the 12s window gate. Its watchdog allows 30s of silence.
          const ready = services.localPtyProviderReady
          for (const stage of ['daemon-still-starting', 'daemon-final-wait']) {
            if ((await withTimeoutResult(ready, LOCAL_PTY_STARTUP_FAIL_OPEN_TIMEOUT_MS / 3)).ok) {
              return
            }
            onProgress?.(stage)
          }
          await ready
        })
      }
      if (elevatedTerminalRestart && getDaemonProvider()) {
        const { signal, confirm } = elevatedTerminalRestart
        await timed('administrator-terminals', async () => {
          const { restartLocalTerminalsAfterElevation } =
            await import('../windows/restart-local-terminals-after-elevation')
          await restartLocalTerminalsAfterElevation(signal, confirm, () =>
            onProgress?.('administrator-daemon-start')
          )
        }).catch((error) => console.warn('[daemon] Elevated terminal restart failed:', error))
      }
    }
  }
}
