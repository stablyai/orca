import { app, type BrowserWindow } from 'electron'
import {
  cleanupClosedWindowBrowserGuests,
  clearBrowserTabMutes
} from '../../window/browser-window-close-cleanup'
import { createMainWindow, loadMainWindow } from '../../window/createMainWindow'
import {
  recordCrashBreadcrumb,
  recordCoalescedCrashBreadcrumb
} from '../../crash-reporting/breadcrumbs/crash-breadcrumb-store'
import { recordDurableCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import { shouldRecoverRendererAfterProcessGone } from '../../crash-reporting/process-exits/process-gone-classification'
import { resolveConsent } from '../../telemetry/consent'
import { trackAppOpenedOnce } from '../../telemetry/client'
import { ensureWindowsUserDataAclGrant } from '../windows-startup/windows-user-data-acl'
import { probeWindowsInstallDirAcl } from '../windows-install-permissions/windows-install-dir-acl-probe'
import {
  noteWindowsInstallDirAclProbePending,
  startWindowsInstallDirAclRepairIfPoisoned
} from '../windows-install-permissions/windows-install-dir-acl-recovery'
import { logStartupMilestone } from '../../diagnostics/startup-diagnostics'
import {
  notifyMainWindowBecameVisible,
  notifyMainWindowFocused,
  notifyMainWindowHidden,
  trackMainWindowShown
} from '../../window/visibility/main-window-visibility'
import { clearTrayAttentionOnFocus, setTrayAttention } from '../../tray/system-tray'
import { createSystemTrayDeferred } from './main-window-actions'
import { showRendererRecoveryPrompt } from './main-window-renderer-recovery-prompt'
import { installMainWindowAgentStatusListeners } from './main-window-agent-status'
import { mainProcessState as state } from '../main-process-state'
import {
  hasFullTrustWindow,
  isFullTrustWindowSender,
  mainWindow
} from '../../window/app-window-registry'
import { abortMainProcessQuit } from '../quit/main-process-quit'
import { freezeWindowOwnershipForQuit } from '../../window/ownership/window-ownership-quit'
import {
  clearExpectedRendererReload,
  markExpectedRendererReload,
  markRecoveryReloadInFlight,
  getExpectedTeardownScope,
  recordProcessGoneCrash
} from './main-window-lifecycle-flags'
import { watchGpuFallbackRecoveredLaunchPrompt } from '../gpu-recovery/gpu-fallback-recovered-launch-gate'
import { presentGpuFallbackRecoveredLaunchPrompt } from '../gpu-recovery/gpu-lifecycle'
import {
  resumeSyntheticTitleSpinnerTimer,
  stopSyntheticTitleSpinnerTimer
} from './synthetic-title-runtime'
import { requireMainWindowServices } from './main-window-service-readiness'
import { recordRendererLaunchFailureProbe } from '../../window/renderer-recovery/renderer-launch-failure-probe'
import { watchBrowserMainWindowReadiness } from '../../browser/guest-lifecycle/browser-main-window-readiness'
import { trackBrowserExtensionMainWindowIfLoaded } from '../../browser/extensions/browser-extension-runtime-hooks'

import { isResourceWindowVisible } from '../../window/visibility/resource-view-admission'
import {
  applyBackgroundActivationPolicy,
  applyServeDesktopWindowActivationPolicy,
  isWindowlessLaunch
} from '../../window/activation/foreground-activation-policy'
import { watchMainWindowLaunch } from './main-window-launch-watch'
import { createBackendDesktopCoreCalls } from '../../ipc/runtime-client/backend-core-calls'
import { flushBackendOnSessionEnd } from '../../ipc/runtime-client/backend-shutdown-checkpoint'
import { isDesktopCoreOwnerBackend } from '../../../shared/backend/desktop-core-owner-switch'
import type { MainWindowOpenOptions } from '../../window/main-window/main-window-contracts'
import { installedBundleRestart } from '../quit/installed-bundle-restart'
import { isCrashReportReason } from '../../../shared/crash-reporting/crash-reporting'
import { argvRequestsBackgroundOpen } from '../../../shared/app-lifecycle/launch/background-open-argv'

const TRAY_CREATE_FALLBACK_MS = 12_000
const AGENT_STATE_CRASH_BREADCRUMB_MIN_INTERVAL_MS = 30_000
let backendMainWindowLoadedListener: (() => void) | null = null

export function setBackendMainWindowLoadedListener(listener: (() => void) | null): void {
  backendMainWindowLoadedListener = listener
}

export async function openMainWindow(options: MainWindowOpenOptions = {}): Promise<BrowserWindow> {
  logStartupMilestone('open-main-window-start')
  // The launch's first window honours the background request `orca open` put on its argv.
  const revealInBackground =
    options.revealInBackground ??
    (!state.hasOpenedMainWindow && argvRequestsBackgroundOpen(process.argv))
  const backendOwned = isDesktopCoreOwnerBackend() && !state.isServeMode
  const keybindings = backendOwned
    ? null
    : requireMainWindowServices({
        store: state.store,
        runtime: state.core.runtime,
        stats: state.core.stats,
        rateLimits: state.core.rateLimits,
        automations: state.core.automations,
        codexAccounts: state.core.codexAccounts,
        codexRuntimeHome: state.core.codexRuntimeHome,
        claudeAccounts: state.core.claudeAccounts,
        claudeRuntimeAuth: state.core.claudeRuntimeAuth,
        keybindings: state.core.keybindings
      }).keybindings
  if (process.platform === 'win32') {
    logStartupMilestone('acl-grant-start')
    ensureWindowsUserDataAclGrant(app.getPath('userData'), {
      onDone: (result) => {
        logStartupMilestone('acl-grant-done', { mode: result.mode })
        if (result.mode === 'failed') {
          console.warn('[win32-acl] userData ACL grant failed:', result.reason)
        }
      }
    })
    // Probe DACL read-only: 0x80000003 child deaths cannot identify install permissions themselves (electron/electron#51761).
    const probeDispatched = probeWindowsInstallDirAcl({
      isServeMode: state.isServeMode,
      onDone: (data) =>
        startWindowsInstallDirAclRepairIfPoisoned(data, {
          isServeMode: state.isServeMode,
          userDataPath: app.getPath('userData'),
          appVersion: app.getVersion()
        })
    })
    // Arm only when the once-per-process probe dispatches; reopened windows must not wait on an already-settled verdict.
    if (probeDispatched) {
      noteWindowsInstallDirAclProbePending()
    }
  }
  if (state.isServeMode) {
    applyServeDesktopWindowActivationPolicy({ warn: console.warn, background: revealInBackground })
  }
  const window = createMainWindow(state.nativeSettings, {
    getIsQuitting: () => state.isQuitting,
    onQuitAborted: abortMainProcessQuit,
    onSystemSessionEnding: () => {
      if (backendOwned && state.backend?.getConnectionState().connected) {
        void createBackendDesktopCoreCalls(state.backend)
          .recordSystemSessionEnd()
          .catch((error: unknown) => console.warn('[quit] System session end failed:', error))
      }
    },
    onSessionEnd: () => {
      if (backendOwned) {
        flushBackendOnSessionEnd(state.backend)
      }
      freezeWindowOwnershipForQuit()
    },
    onRendererProcessGone: (details, webContentsId, liveness) => {
      recordProcessGoneCrash(
        'renderer',
        'renderer',
        details.reason,
        details.exitCode ?? null,
        { processType: 'renderer', ...liveness },
        webContentsId
      )
      // launch-failed hides cause; errno can prove process exhaustion such as EAGAIN.
      if (details.reason === 'launch-failed' && !state.isQuitting) {
        void recordRendererLaunchFailureProbe(details)
      }
      // On macOS a renderer started after a bundle swap can exit with code 3 before loading, even as "clean-exit".
      const failedMacReopen =
        process.platform === 'darwin' &&
        app.isPackaged &&
        details.reason === 'clean-exit' &&
        details.exitCode === 3 &&
        !liveness.rendererDocumentLoaded
      if (
        (isCrashReportReason(details.reason) || failedMacReopen) &&
        getExpectedTeardownScope(webContentsId, false) === 'none'
      ) {
        void installedBundleRestart.onRendererExit()
      }
    },
    shouldRecoverRenderer: (details, webContentsId) =>
      !installedBundleRestart.isReloadSuppressed() &&
      shouldRecoverRendererAfterProcessGone({
        reason: details.reason,
        expectedTeardown: getExpectedTeardownScope(webContentsId, false)
      }),
    isRendererRecoveryHeld: installedBundleRestart.isReloadSuppressed,
    subscribeRendererRecoveryResume: installedBundleRestart.onReloadHoldReleased,
    onRendererRecoveryExhausted: (recovery) => {
      const { details, recentRecoveryCount, cause, lowCommit } = recovery
      // Name non-breaker failures separately so diagnostics do not misreport an opened breaker.
      recordDurableCrashBreadcrumb(
        cause === 'reload-stalled'
          ? 'renderer_recovery_reload_exhausted'
          : cause === 'launch-failed'
            ? 'renderer_recovery_launch_backoff_exhausted'
            : cause === 'low-commit'
              ? 'renderer_recovery_low_commit_prompt'
              : 'renderer_recovery_circuit_breaker_open',
        {
          reason: details.reason,
          exitCode: details.exitCode ?? null,
          recentRecoveryCount,
          ...lowCommit
        }
      )
      void showRendererRecoveryPrompt(recovery)
    },
    deferLoad: true,
    ...(options.revealOnDidFinishLoad === true ? { revealOnDidFinishLoad: true } : {}),
    revealInBackground,
    title: state.devInstanceIdentity?.name ?? app.name,
    getKeybindings: () =>
      (backendOwned ? state.core.keybindings : keybindings)?.getOverrides() ?? {},
    getFloatingWorkspaceShortcutsActive: () =>
      (backendOwned
        ? state.core.keybindings
        : keybindings
      )?.committedFloatingWorkspaceShortcutsActive() ?? false,
    onBeforeReload: ({ ignoreCache, webContentsId }) => {
      if (isFullTrustWindowSender({ id: webContentsId, isDestroyed: () => false })) {
        markExpectedRendererReload(webContentsId)
      }
      recordCrashBreadcrumb('manual_reload_requested', { ignoreCache })
    },
    // Manual retries also preserve PTYs, but have their own intent breadcrumb.
    onBeforeRecoveryReload: (webContentsId, trigger) => {
      markRecoveryReloadInFlight(webContentsId)
      if (trigger === 'automatic') {
        recordDurableCrashBreadcrumb('renderer_recovery_reload')
      }
    },
    // Pair the intent breadcrumb with its path-free outcome.
    onRecoveryReloadOutcome: ({ status, ...outcome }) => {
      recordDurableCrashBreadcrumb(`renderer_recovery_reload_${status}`, outcome)
    }
  })
  recordCrashBreadcrumb('main_window_created')
  logStartupMilestone('window-created')
  if (!state.hasOpenedMainWindow && !state.isServeMode && !isWindowlessLaunch()) {
    watchMainWindowLaunch(window, { isQuitting: () => state.isQuitting })
  }
  const createTray = createSystemTrayDeferred(window, () => logStartupMilestone('tray-created'))
  window.once('ready-to-show', () => {
    logStartupMilestone('ready-to-show')
    setImmediate(createTray)
  })
  window.once('show', () => {
    logStartupMilestone('window-shown')
  })
  // Must precede listeners that read isWindowShownAndVisible synchronously during 'show', before any await.
  trackMainWindowShown(window)
  watchGpuFallbackRecoveredLaunchPrompt(window, () => {
    void presentGpuFallbackRecoveredLaunchPrompt(window)
  })
  const trayCreateFallback = setTimeout(createTray, TRAY_CREATE_FALLBACK_MS)
  trayCreateFallback.unref?.()
  const rendererWebContentsId = window.webContents.id
  if (backendOwned) {
    window.webContents.on('did-navigate', clearBrowserTabMutes)
  }
  const onFirstWindowLoad = (): void => {
    clearExpectedRendererReload(rendererWebContentsId)
    recordCrashBreadcrumb('main_window_loaded')
    logStartupMilestone('did-finish-load')
    // Reload removes the listener; hold pushes until the fresh renderer pulls to prove readiness.
    state.osDocumentOpenListenerReady = false
    const currentStore = state.store
    if (currentStore && resolveConsent(currentStore.getSettings()).effective === 'enabled') {
      trackAppOpenedOnce()
    } else if (backendOwned) {
      backendMainWindowLoadedListener?.()
    }
  }
  window.webContents.on('did-finish-load', onFirstWindowLoad)
  state.hasOpenedMainWindow = true
  window.on('closed', () => {
    // The registry already dropped this window; a replacement or a pop-out window may still be open.
    if (state.isServeMode && !hasFullTrustWindow()) {
      applyBackgroundActivationPolicy({ serveWithoutDesktopWindow: true, warn: console.warn })
    }
    clearExpectedRendererReload(rendererWebContentsId)
    if (backendOwned) {
      cleanupClosedWindowBrowserGuests(rendererWebContentsId)
    }
    if (!hasFullTrustWindow()) {
      stopSyntheticTitleSpinnerTimer()
    }
  })
  // Watch before async service setup so readiness queries never see a registered-but-unwatched window.
  watchBrowserMainWindowReadiness(window)
  const hostInitialization = Promise.withResolvers<void>()
  try {
    if (backendOwned) {
      const [{ registerTccPromptNoticeHandlers }, { initTccPromptNotice }] = await Promise.all([
        import('../../window/tcc-prompt-notice-handlers'),
        import('../../macos-permissions/macos-tcc-prompt-notice')
      ])
      if (!window.isDestroyed() && mainWindow() === window && !state.isQuitting) {
        registerTccPromptNoticeHandlers(window)
        initTccPromptNotice(window, { deferWatchUntilReadyToShow: true })
      }
    } else {
      const { attachMainWindowCoreServices } = await import('./main-window-core-services')
      await attachMainWindowCoreServices(window, {
        hostInitialization: hostInitialization.promise,
        markExpectedRendererReload,
        recordRendererReload: (ignoreCache) =>
          recordCrashBreadcrumb('renderer_reload_requested', { ignoreCache })
      })
    }
    if (window.isDestroyed() || mainWindow() !== window || state.isQuitting) {
      throw new Error('Main window closed while preparing services')
    }
  } catch (error) {
    hostInitialization.resolve()
    if (!window.isDestroyed()) {
      window.destroy()
    }
    throw error
  }
  const publishResourceVisibility = (): void => {
    if (!window.isDestroyed()) {
      window.webContents.send('memory:resourceWindowVisibility', isResourceWindowVisible(window))
    }
  }
  window.on('show', publishResourceVisibility)
  window.on('restore', publishResourceVisibility)
  window.on('hide', publishResourceVisibility)
  window.on('minimize', publishResourceVisibility)
  trackBrowserExtensionMainWindowIfLoaded(window)
  window.on('show', resumeSyntheticTitleSpinnerTimer)
  window.on('restore', resumeSyntheticTitleSpinnerTimer)
  window.on('hide', stopSyntheticTitleSpinnerTimer)
  window.on('minimize', stopSyntheticTitleSpinnerTimer)
  window.on('show', notifyMainWindowBecameVisible)
  window.on('restore', notifyMainWindowBecameVisible)
  window.on('focus', notifyMainWindowFocused)
  window.on('hide', notifyMainWindowHidden)
  window.on('minimize', notifyMainWindowHidden)
  window.on('show', () => setTrayAttention(false))
  window.on('restore', () => setTrayAttention(false))
  app.off('browser-window-focus', clearTrayAttentionOnFocus)
  app.on('browser-window-focus', clearTrayAttentionOnFocus)
  installMainWindowAgentStatusListeners({
    onRecordAgentState: (agentType, status) =>
      recordCoalescedCrashBreadcrumb({
        name: 'agent_state_changed',
        data: { agentType, state: status },
        coalesceKey: `agent:${agentType}:${status}`,
        minIntervalMs: AGENT_STATE_CRASH_BREADCRUMB_MIN_INTERVAL_MS
      })
  })
  logStartupMilestone('load-start')
  loadMainWindow(window, options.loadObserver)
  hostInitialization.resolve()
  return window
}
