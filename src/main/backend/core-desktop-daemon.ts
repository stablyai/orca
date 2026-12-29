import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
import { LOCAL_PTY_STARTUP_FAIL_OPEN_TIMEOUT_MS } from '../daemon/launch/local-pty-startup-timeout'
import { inspectRecordedRetainedCodexPanes } from '../codex/configuration/homes/codex-retained-pane-inspection'
import { getDaemonProvider } from '../daemon/providers/lifecycle/daemon-provider-state'
import { initializeDesktopProviderScope } from '../startup/pty-startup/daemon-provider-relay-binding'
import { shouldDeferDesktopDaemonStartup } from '../startup/pty-startup/daemon-startup-probes'
import {
  desktopDaemonStartup,
  startDesktopDaemonProvider
} from '../startup/pty-startup/desktop-daemon-startup'
import { reportDaemonError } from '../startup/pty-startup/desktop-daemon-retry'
import { startFirstWindowStartupServices } from '../startup/pty-startup/first-window-startup-services'
import type { Store } from '../persistence/loading-store/store'
import type { createOrcadStartupTiming } from '../orcad/diagnostics/orcad-startup-timing'
import type { BackendCoreHost } from './core-runtime'

export function prepareDesktopDaemon(
  host: BackendCoreHost,
  loginEnvironment: Promise<unknown>,
  timed: ReturnType<typeof createOrcadStartupTiming>['time'],
  store: Store,
  startAgentHookServer: () => Promise<void>
) {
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
          preserveUnresponsiveWork: true,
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
      if (process.versions.bun || elevatedTerminalRestart) {
        return false
      }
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
    startAgentHookServer,
    onDaemonError: reportDaemonError,
    onAgentHookServerError: (error) =>
      console.error('[agent-hooks] Failed to start local hook server:', error)
  })
  return {
    ...services,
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
