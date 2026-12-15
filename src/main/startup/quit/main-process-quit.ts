import { app, dialog, type Event } from 'electron'
import type { browserManager as BrowserManagerInstance } from '../../browser/guest-lifecycle/manager/browser-manager'
import { ORCA_DESKTOP_CORE_OWNER_IS_BACKEND } from '../../../shared/backend/desktop-core-owner-switch'
import { markHostShuttingDown } from './host-shutdown-state'
import {
  finishQuitTeardown,
  quitDiagnosticsDeadlineMs,
  quitTeardownDeadlineMs,
  quitWorkerStoreDeadlineMs,
  type NamedQuitTeardown
} from './quit-teardown-deadline'
import { quitTeardownStartGate } from './quit-teardown-start-gate'
import { disposeUnreadDockBadge, setUnreadDockBadgeCount } from '../../dock/unread-badge'
import { destroySystemTray } from '../../tray/system-tray'
import { waitForMacMenuBarRetirement } from '../../tray/mac-menu-bar-tray'
import {
  applyTeamPolicyBeforeQuit,
  isNativeUpdateInstallUnderWay,
  isQuittingForUpdate
} from '../../updater/updater-service-slot'
import { isSystemSessionEnding } from '../../crash-reporting/process-exits/expected-teardown-state'
import { recordUpdaterLifecycle } from '../../updater/updater-lifecycle-diagnostics'
import { stopTccPromptNotice } from '../../macos-permissions/macos-tcc-prompt-notice'
import { installWindowAllClosedHandler } from './window-all-closed-quit-handler'
import { mainProcessState as state } from '../main-process-state'
import { clearExpectedRendererReload } from '../main-window/main-window-lifecycle-flags'
import { isDevParentShutdownRequested } from '../configure-process'
import { fenceDesktopCore } from '../../core-desktop/desktop-core-quit-fence'
import { appWindowList } from '../../window/window-list/app-window-list-coordinator'
import { quitAttemptCoordinator } from '../../window/quit-attempt-coordinator'
import { fenceMainProcessCloudOnQuit } from '../cloud-startup/cloud-lifecycle'
import { stopQuitService } from './quit-service-stop'
import { installedBundleRestart } from './installed-bundle-restart'
import { explainIncompleteDaemonStop } from './quit-and-stop-all-sessions-prompt'

// First will-quit pass awaits teardown; the re-fired pass must exit without starting writes again.
let daemonDisconnectDone = false
let completeQuitInProgress = false

export function quitCompletely(): void {
  // Keep the confirmed choice if the macOS update guard defers before-quit.
  completeQuitInProgress = true
  app.quit()
}

export function abortMainProcessQuit(): void {
  state.isQuitting = false
  completeQuitInProgress = false
  quitAttemptCoordinator.abortAttempt()
  clearExpectedRendererReload()
  appWindowList.resumeAfterQuitAborted()
  state.core.runtime?.windowOwnership?.resumeAfterQuitAborted()
  state.store?.resumeAfterQuitAborted?.()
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
    state.isQuitting = true
    if (isNativeUpdateInstallUnderWay() || isSystemSessionEnding()) {
      quitAttemptCoordinator.clearActiveAttempt()
    } else {
      quitAttemptCoordinator.beginAttempt()
    }
    appWindowList.freezeAndFlushForQuit()
    state.core.runtime?.windowOwnership?.freezeForQuit()
    state.store?.markQuitPending?.()
    fenceDesktopCore(state.core)
  })
}

function stopNativeObserversAndTray(updateQuitInProgress: boolean, completeQuit: boolean): void {
  state.unsubscribeSystemResumeBroadcast?.()
  state.unsubscribeSystemResumeBroadcast = null
  state.unsubscribeWakeSignalClock?.()
  state.unsubscribeWakeSignalClock = null
  state.stopDesktopPresenceReporter?.()
  state.stopDesktopPresenceReporter = null
  // Keep log-stream diagnostics alive through renderer quit vetoes.
  stopTccPromptNotice()
  if (updateQuitInProgress) {
    const daemonTeardown = completeQuit ? 'shutdown' : 'disconnect'
    recordUpdaterLifecycle(
      'will_quit_cleanup_started',
      { daemonTeardown },
      { message: `will-quit cleanup for update install; daemonTeardown=${daemonTeardown}` }
    )
  }
  // Remove the Windows tray icon only after renderer vetoes are past.
  destroySystemTray()
  setUnreadDockBadgeCount(0)
  disposeUnreadDockBadge()
}

function retireBrowsers(browserManager: typeof BrowserManagerInstance | null): NamedQuitTeardown[] {
  const browserSessionCookieFlush =
    import('../../browser/cookies/session-restore/browser-session-cookie-restore').then(
      ({ flushBrowserSessionCookiesOnQuit }) => flushBrowserSessionCookiesOnQuit()
    )
  // Await per-session close children so browser daemons cannot retain ports/state after quit (#16367); retire headless owners first to avoid duplicate fanout.
  const browserShutdown = (async (): Promise<void> => {
    await state.core.runtime?.getOffscreenBrowserBackend()?.destroyAll?.()
    await state.core.runtime?.getAgentBrowserBridge()?.destroyAllSessions()
  })()
  // Local SSH browser routes own loopback listeners and ssh -N -D children that must not outlive the app (P2-4).
  const localSshRouteShutdown =
    import('../../browser/routing/local-host-partitions/local-ssh-browser-route')
      .then((routes) => routes.closeAllLocalSshBrowserRoutes())
      .catch(() => {})
  if (browserManager) {
    browserManager.setBrowserGuestStateChangedListener(null)
    browserManager.setWindowPageRowChangedListener(null)
    browserManager.setOffscreenTabOpener(null)
    browserManager.setServerPagePopupPresenter(null)
  }
  return [
    { name: 'browser', promise: browserShutdown },
    { name: 'browser-session-cookies', promise: browserSessionCookieFlush },
    { name: 'local-ssh-browser-routes', promise: localSshRouteShutdown }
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
    fenceMainProcessCloudOnQuit()
    stopQuitService('hook status updates', () => state.core.uninstallHookStatusRepublish?.())
    state.core.uninstallHookStatusRepublish = null
    stopQuitService('keep-awake status updates', () => state.unsubscribeAgentAwakeStatusChanges?.())
    state.unsubscribeAgentAwakeStatusChanges = null
    stopQuitService('keep-awake', () => state.agentAwakeService?.dispose())
    state.agentAwakeService = null
    const updateQuitInProgress = isQuittingForUpdate()
    const completeQuit = completeQuitInProgress
    const deadlineAt = Date.now() + quitTeardownDeadlineMs(updateQuitInProgress)
    const isBackendOwned = ORCA_DESKTOP_CORE_OWNER_IS_BACKEND && !state.isServeMode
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
      let localDaemonsStopped = false
      try {
        const browserManagerMod =
          await import('../../browser/guest-lifecycle/manager/browser-manager').catch(() => null)
        const browserManager = browserManagerMod?.browserManager ?? null
        let coreTeardowns: NamedQuitTeardown[]
        if (hasDesktopCore) {
          const [browserBridgeMod, { beginDesktopCoreShutdown }] = await Promise.all([
            import('../../ipc/browser/desktop-browser-bridge-reconcile').catch(() => null),
            import('../../core-desktop/desktop-core-shutdown')
          ])
          const disposeDesktopBrowserBridgeControl =
            browserBridgeMod?.disposeDesktopBrowserBridgeControl ?? null
          coreTeardowns = beginDesktopCoreShutdown(
            state.core,
            {
              store: state.store,
              releaseAdmission: () => {
                state.profileStateAdmission?.release()
                state.profileStateAdmission = undefined
              }
            },
            updateQuitInProgress && !completeQuit ? 'update' : 'quit',
            {
              afterPushStopped: () =>
                stopNativeObserversAndTray(updateQuitInProgress, completeQuit),
              retireBrowsers: () => retireBrowsers(browserManager),
              stopUsageBackend: () => state.backend?.stop(),
              retireBrowserClientHosts: () => {
                disposeDesktopBrowserBridgeControl?.()
                return [
                  {
                    name: 'browser-client-hosts',
                    promise:
                      import('../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-runtime').then(
                        ({ shutdownPairedRuntimeBrowserClientHosts }) =>
                          shutdownPairedRuntimeBrowserClientHosts()
                      )
                  },
                  {
                    name: 'paired-port-forwards',
                    promise: import('../../ports/paired-forwards/paired-port-forwards').then(
                      ({ closeAllPairedPortForwards }) => closeAllPairedPortForwards()
                    )
                  }
                ]
              },
              isDevParentShutdown: isDevParentShutdownRequested,
              daemonStopDeadlineAt: completeQuit ? deadlineAt : undefined
            }
          )
        } else {
          // Backend-owned or early pre-store quit: avoid desktop-core chunks and keep any startup admission held until exit.
          markHostShuttingDown()
          stopNativeObserversAndTray(updateQuitInProgress, completeQuit)
          if (browserManager) {
            browserManager.setBrowserGuestStateChangedListener(null)
            browserManager.setWindowPageRowChangedListener(null)
            browserManager.setOffscreenTabOpener(null)
            browserManager.setServerPagePopupPresenter(null)
          }
          const backendStop = state.backend?.stop() ?? Promise.resolve()
          coreTeardowns = [{ name: 'backend', promise: backendStop }]
          if (completeQuit) {
            coreTeardowns.push({
              name: 'daemon',
              promise: backendStop.then(async () => {
                const { stopDesktopProfileTerminalDaemons } =
                  await import('../../daemon/launch/local-terminal-daemon-stop')
                await stopDesktopProfileTerminalDaemons(deadlineAt)
              })
            })
          }
        }
        if (completeQuit) {
          const daemonTeardown = coreTeardowns.find(({ name }) => name === 'daemon')
          void daemonTeardown?.promise.then(
            () => {
              localDaemonsStopped = true
            },
            (error: unknown) => console.error('[quit] Failed to stop local daemons:', error)
          )
        }
        // Bound unsettled transports so quit cannot hang (#9447); atomic swaps preserve old files if a debounce is lost.
        const { teardownsFulfilled } = await finishQuitTeardown({
          teardowns: [
            ...coreTeardowns,
            // Set by afterPushStopped above; quit observes the helper's exit.
            { name: 'menu-bar-helper', promise: waitForMacMenuBarRetirement() },
            {
              name: 'install-park',
              promise: import('../../updater/lifecycle/serve-supervisor-install-park').then(
                ({ pendingServeSupervisorQuitCommit }) => pendingServeSupervisorQuitCommit()
              )
            }
          ],
          deadlineMs: completeQuit
            ? Math.max(0, deadlineAt - Date.now())
            : quitTeardownDeadlineMs(updateQuitInProgress),
          // After the teardown, so they save every write it accepted; each never rejects.
          closeDataStores: async () => {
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
          await maintainOrchestrationDbAtQuit(state.core.runtime, {
            convert: !state.isServeMode && !updateQuitInProgress
          })
        }
      } catch (error) {
        console.error('[quit] Desktop core shutdown failed:', error)
      } finally {
        if (completeQuit && !localDaemonsStopped) {
          await explainIncompleteDaemonStop(updateQuitInProgress, (options) =>
            dialog.showMessageBox(options)
          )
        }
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
