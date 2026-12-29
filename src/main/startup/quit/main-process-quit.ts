import { app, type Event } from 'electron'
import {
  closeBrowserHubLoader,
  getLoadedBrowserHub,
  type BrowserHub
} from '../../browser/hub/browser-hub-loader'
import { isDesktopCoreOwnerBackend } from '../../../shared/backend/desktop-core-owner-switch'
import {
  clearHostQuitPending,
  markHostQuitPending,
  markHostShuttingDown
} from '../../host/host-shutdown-state'
import {
  finishQuitTeardown,
  quitDiagnosticsDeadlineMs,
  quitTeardownDeadlineMs,
  quitWorkerStoreDeadlineMs,
  type NamedQuitTeardown
} from './quit-teardown-deadline'
import { quitTeardownStartGate } from '../../host/quit-teardown-start-gate'
import { disposeUnreadDockBadge, setUnreadDockBadgeCount } from '../../dock/unread-badge'
import { destroySystemTray } from '../../tray/system-tray'
import { waitForMacMenuBarRetirement } from '../../tray/mac-menu-bar-tray'
import {
  applyTeamPolicyBeforeQuit,
  isNativeUpdateInstallUnderWay,
  isQuittingForUpdate,
  recordInstallOnNormalQuit
} from '../../updater/updater-service-slot'
import { isSystemSessionEnding } from '../../crash-reporting/process-exits/expected-teardown-state'
import { recordDurableCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import { recordUpdaterLifecycle } from '../../updater/updater-lifecycle-diagnostics'
import { stopTccPromptNotice } from '../../macos-permissions/macos-tcc-prompt-notice'
import { installWindowAllClosedHandler } from './window-all-closed-quit-handler'
import { mainProcessState as state } from '../main-process-state'
import { clearExpectedRendererReload } from '../main-window/main-window-lifecycle-flags'
import { isDevParentShutdownRequested } from '../configure-process'
import { fenceDesktopCore } from '../../core-desktop/desktop-core-quit-fence'
import { appWindowList } from '../../window/window-list/app-window-list-coordinator'
import {
  freezeWindowOwnershipForQuit,
  resumeWindowOwnershipAfterQuitAborted
} from '../../window/ownership/window-ownership-quit'
import { quitAttemptCoordinator } from '../../window/quit-attempt-coordinator'
import { fenceMainProcessCloudOnQuit } from '../cloud-startup/cloud-lifecycle'
import { drainBackendShutdownCheckpoint } from '../../ipc/runtime-client/backend-shutdown-checkpoint'
import { stopQuitService } from './quit-service-stop'
import { stopSpeechBeforeExit } from './speech-quit-shutdown'
import { cleanUpGrokHooksOnWindows } from './grok-hook-cleanup'
import { installedBundleRestart } from './installed-bundle-restart'

// First will-quit pass awaits teardown; the re-fired pass must exit without starting writes again.
let daemonDisconnectDone = false

export function abortMainProcessQuit(): void {
  clearHostQuitPending()
  state.isQuitting = false
  quitAttemptCoordinator.abortAttempt()
  clearExpectedRendererReload()
  appWindowList.resumeAfterQuitAborted()
  resumeWindowOwnershipAfterQuitAborted()
  // A vetoed replaced-bundle restart held back renderer recovery; hand it back.
  installedBundleRestart.onQuitAborted()
}

function installBeforeQuitHandler(): void {
  app.on('before-quit', (event: Event) => {
    if (event.defaultPrevented) {
      return
    }
    applyTeamPolicyBeforeQuit()
    if (isQuittingForUpdate()) {
      recordUpdaterLifecycle('before_quit_allowed', undefined, {
        message: 'before-quit allowed for update install'
      })
    }
    markHostQuitPending()
    state.isQuitting = true
    if (isNativeUpdateInstallUnderWay() || isSystemSessionEnding()) {
      quitAttemptCoordinator.clearActiveAttempt()
    } else {
      quitAttemptCoordinator.beginAttempt()
    }
    appWindowList.freezeAndFlushForQuit()
    freezeWindowOwnershipForQuit()
    fenceDesktopCore(state.core)
  })
}

function stopNativeObserversAndTray(updateQuitInProgress: boolean): void {
  state.unsubscribeSystemResumeBroadcast?.()
  state.unsubscribeSystemResumeBroadcast = null
  state.unsubscribeWakeSignalClock?.()
  state.unsubscribeWakeSignalClock = null
  state.stopDesktopPresenceReporter?.()
  state.stopDesktopPresenceReporter = null
  // Keep log-stream diagnostics alive through renderer quit vetoes.
  stopTccPromptNotice()
  if (updateQuitInProgress) {
    recordUpdaterLifecycle(
      'will_quit_cleanup_started',
      { daemonTeardown: 'disconnect' },
      { message: 'will-quit cleanup for update install; daemonTeardown=disconnect' }
    )
  }
  // Remove the Windows tray icon only after renderer vetoes are past.
  destroySystemTray()
  setUnreadDockBadgeCount(0)
  disposeUnreadDockBadge()
}

function retireBrowserClientHosts(hub: Promise<BrowserHub> | null): NamedQuitTeardown {
  return {
    name: 'browser-client-hosts',
    promise:
      hub?.then(async () => {
        const { hasLoadedPairedRuntimeBrowserClientHosts } =
          await import('../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-state')
        if (!hasLoadedPairedRuntimeBrowserClientHosts()) {
          return
        }
        const { shutdownPairedRuntimeBrowserClientHosts } =
          await import('../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-runtime')
        await shutdownPairedRuntimeBrowserClientHosts()
      }) ?? Promise.resolve()
  }
}

function retireBrowsers(hub: Promise<BrowserHub> | null): NamedQuitTeardown[] {
  if (!hub) {
    return []
  }
  return [
    {
      name: 'browser',
      promise: hub.then(async () => {
        // Headless owners retire before the per-session children they share with the agent bridge.
        await state.core.runtime?.parts.browser.getOffscreenBrowserBackend()?.destroyAll?.()
        const bridge =
          state.core.runtime?.parts.browser.getAgentBrowserBridge() ?? state.agentBrowserBridge
        await bridge?.destroyAllSessions()
      })
    },
    {
      name: 'browser-session-cookies',
      promise: hub.then(async () => {
        const { flushBrowserSessionCookiesOnQuit } =
          await import('../../browser/cookies/session-restore/browser-session-cookie-restore')
        await flushBrowserSessionCookiesOnQuit()
      })
    },
    {
      name: 'browser-route-startup',
      promise: hub.then((browser) => browser.whenBrowserRoutePartitionsReady())
    },
    {
      name: 'local-ssh-browser-routes',
      promise: hub.then(async () => {
        const { closeAllLocalSshBrowserRoutes } =
          await import('../../browser/routing/local-host-partitions/local-ssh-browser-route')
        await closeAllLocalSshBrowserRoutes()
      })
    }
  ]
}

function installWillQuitHandler(): void {
  app.on('will-quit', (event: Event) => {
    // The second pass must not start fresh writes that process exit would interrupt.
    if (daemonDisconnectDone) {
      return
    }
    // Prevent exit before awaiting work. Synchronous network-profile writes would block the same thread as their deadline timer (#9447).
    if (!quitTeardownStartGate.tryStart(event)) {
      return
    }
    if (process.platform === 'win32') {
      recordDurableCrashBreadcrumb('main_process_quit_committed')
    }
    fenceMainProcessCloudOnQuit()
    stopQuitService('hook status updates', () => state.core.uninstallHookStatusRepublish?.())
    state.core.uninstallHookStatusRepublish = null
    stopQuitService('keep-awake status updates', () => state.unsubscribeAgentAwakeStatusChanges?.())
    state.unsubscribeAgentAwakeStatusChanges = null
    stopQuitService('keep-awake', () => state.agentAwakeService?.dispose())
    state.agentAwakeService = null
    const updateQuitInProgress = isQuittingForUpdate()
    const installOnQuitRecorded = recordInstallOnNormalQuit()
    const isBackendOwned = isDesktopCoreOwnerBackend() && !state.isServeMode
    const hasDesktopCore = !isBackendOwned && Boolean(state.core.runtime || state.store)
    // Not awaited: signals catalog git to stop without delaying quit; the startup sweep catches leftovers.
    if (hasDesktopCore && (state.core.pluginService || state.core.pendingPluginInitialization)) {
      void import('../../plugins/installation/plugin-git-repository')
        .then(({ abortPluginGitForShutdown }) => abortPluginGitForShutdown())
        .catch(() => {})
    }
    if (hasDesktopCore) {
      void import('../../git/source-control/diffs/git-cat-file-batch-pool')
        .then(({ shutdownGitCatFileBatchPool }) => shutdownGitCatFileBatchPool())
        .catch(() => {})
    }
    void (async () => {
      try {
        const hub = closeBrowserHubLoader()
        const browserManager = getLoadedBrowserHub()?.browserManager
        browserManager?.setBrowserGuestStateChangedListener(null)
        browserManager?.setWindowPageRowChangedListener(null)
        browserManager?.setOffscreenTabOpener(null)
        browserManager?.setServerPagePopupPresenter(null)
        let coreTeardowns: NamedQuitTeardown[]
        if (hasDesktopCore) {
          const [browserBridgeMod, { beginDesktopCoreShutdown }] = await Promise.all([
            import('../../runtime/desktop-browser-bridge/desktop-browser-bridge-reconcile').catch(
              () => null
            ),
            import('../../core-desktop/desktop-core-shutdown')
          ])
          coreTeardowns = beginDesktopCoreShutdown(
            state.core,
            {
              store: state.store,
              releaseAdmission: () => {
                state.profileStateAdmission?.release()
                state.profileStateAdmission = undefined
              }
            },
            updateQuitInProgress ? 'update' : 'quit',
            {
              afterPushStopped: () => stopNativeObserversAndTray(updateQuitInProgress),
              retireBrowsers: () => retireBrowsers(hub),
              stopUsageBackend: () => state.backend?.stop(),
              retireBrowserClientHosts: () => {
                browserBridgeMod?.disposeDesktopBrowserBridgeControl()
                return [
                  retireBrowserClientHosts(hub),
                  {
                    name: 'paired-port-forwards',
                    promise: import('../../ports/paired-forwards/paired-port-forwards').then(
                      ({ closeAllPairedPortForwards }) => closeAllPairedPortForwards()
                    )
                  }
                ]
              },
              isDevParentShutdown: isDevParentShutdownRequested,
              installOnQuitRecorded
            }
          )
        } else {
          // Backend-owned or early pre-store quit: avoid desktop-core chunks and keep any startup admission held until exit.
          markHostShuttingDown()
          stopNativeObserversAndTray(updateQuitInProgress)
          const pendingCheckpoint = state.awaitPendingBackendShutdownCheckpoint
          state.awaitPendingBackendShutdownCheckpoint = null
          const checkpointDrainMs = Math.max(
            1_000,
            Math.floor(quitTeardownDeadlineMs(updateQuitInProgress) / 2)
          )
          const backendStop = (async () => {
            await drainBackendShutdownCheckpoint(
              pendingCheckpoint,
              checkpointDrainMs,
              state.backend
            )
            try {
              await state.backend?.stop(updateQuitInProgress ? 'update' : 'quit')
            } finally {
              if (isBackendOwned) {
                await cleanUpGrokHooksOnWindows()
              }
            }
          })()
          coreTeardowns = [
            { name: 'backend', promise: backendStop },
            retireBrowserClientHosts(hub),
            ...retireBrowsers(hub)
          ]
        }
        // Bound unsettled transports so quit cannot hang (#9447); atomic swaps preserve old files if a debounce is lost.
        const { teardownsFulfilled } = await finishQuitTeardown({
          teardowns: [
            ...coreTeardowns,
            // Set by afterPushStopped above; quit observes the helper's exit.
            { name: 'menu-bar-helper', promise: waitForMacMenuBarRetirement() },
            { name: 'speech', promise: stopSpeechBeforeExit() },
            { name: 'install-on-quit-record', promise: installOnQuitRecorded },
            {
              name: 'install-park',
              promise: import('../../updater/lifecycle/serve-supervisor-install-park').then(
                ({ pendingServeSupervisorQuitCommit }) => pendingServeSupervisorQuitCommit()
              )
            }
          ],
          deadlineMs: quitTeardownDeadlineMs(updateQuitInProgress),
          // After the teardown, so they save every write it accepted; each never rejects.
          closeDataStores: async () => {
            if (!hub) {
              return
            }
            const [
              { closeBrowserExtensionProfileDocumentStores },
              { closeBrowserExtensionProfileStateStore }
            ] = await Promise.all([
              import('../../browser/extensions/profile-storage/browser-extension-profile-document-store'),
              import('../../browser/extensions/profile-storage/browser-extension-profile-state-store')
            ])
            await Promise.all([
              closeBrowserExtensionProfileDocumentStores(),
              closeBrowserExtensionProfileStateStore()
            ])
          },
          closeWorkerStores: async () => {
            const { closeEnvironmentStore } =
              await import('../../../shared/remote-runtime/host-store/runtime-environment-store-worker-client')
            await closeEnvironmentStore()
          },
          workerStoreDeadlineMs: quitWorkerStoreDeadlineMs(updateQuitInProgress),
          shutdownDiagnostics: async () => {
            const [{ shutdownTelemetry }, { shutdownObservability }] = await Promise.all([
              import('../../telemetry/client'),
              import('../../observability/index')
            ])
            await Promise.allSettled([shutdownTelemetry(), shutdownObservability()])
          },
          diagnosticsDeadlineMs: quitDiagnosticsDeadlineMs(updateQuitInProgress)
        })
        // Last: nothing reads the orchestration database again. Returns free pages (about 0.1 s), and on a
        // normal desktop quit converts a small legacy file (2.5 s at most, 3 tries per file); skipped during
        // update restarts so the update exit watchdog has room and the updating bundle is not re-spawned.
        if (teardownsFulfilled && !isDevParentShutdownRequested() && state.core.runtime) {
          const { maintainOrchestrationDbAtQuit } =
            await import('../../runtime/orchestration/db/maintenance/orchestration-db-incremental-conversion')
          await maintainOrchestrationDbAtQuit(state.core.runtime.parts.orchestration, {
            convert: !state.isServeMode && !updateQuitInProgress
          })
        }
      } catch (error) {
        console.error('[quit] Desktop core shutdown failed:', error)
      } finally {
        daemonDisconnectDone = true
        app.quit()
      }
    })()
  })
}

export function installMainProcessQuitHandlers(): void {
  // app.exit skips Electron quit events; stop the log child on forced exits too.
  process.once('exit', stopTccPromptNotice)
  installBeforeQuitHandler()
  installWillQuitHandler()
  installWindowAllClosedHandler()
}
