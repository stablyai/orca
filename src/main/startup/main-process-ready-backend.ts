import { app, session, type BrowserWindow } from 'electron'
import { AGENT_STATUS_BACKEND_READY } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD
} from '#shared/backend/backend-control-lane'
import {
  BACKEND_TELEMETRY_MAIN_TRACK_CHANNEL,
  BACKEND_TELEMETRY_MAIN_WINDOW_LOADED_NOTIFY_CHANNEL,
  BACKEND_TELEMETRY_OWNER_REVOKED_NOTIFY_CHANNEL
} from '#shared/backend/backend-telemetry-ipc-channels'
import { PR_REFRESH_BACKEND_READY } from '../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import { BackendSupervisor } from '../backend-desktop/backend-supervisor'
import { initializeBrowserClientHostId } from '../browser/client-hosts/lifecycle/browser-client-host-id'
import { configureBrowserHubStartup, getLoadedBrowserHub } from '../browser/hub/browser-hub-loader'
import { setBrowserNetworkProxySettingsResolver } from '../browser/sessions/proxy/browser-session-proxy'
import { createDetachedNativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { installMainThreadHangWatchdog } from '../hang-watchdog/main-thread-hang-watchdog'
import { preservePreviousHangDetection } from '../hang-watchdog/previous-hang-detection'
import { registerLazyDocPreviewGrantHandlers } from '../ipc/register-lazy-doc-preview-grant-handlers'
import {
  registerLazyPetWindowHandlers,
  registerLazyWorkspaceSpaceWindowHandlers
} from '../ipc/register-core-handlers/lazy-secondary-ipc-handlers'
import { registerRendererShutdownCheckpointHandler } from '../ipc/renderer-shutdown-checkpoint'
import { registerSettingsGetSyncHandler } from '../ipc/settings/settings-get-sync-handler'
import { scheduleWindowsToastActivatorRegistration } from '../ipc/notifications/windows-toast-activator-registration'
import {
  forwardSystemPowerSignalsToBackend,
  forwardWslSignalsToBackend,
  setDesktopSettingsSnapshotHandler
} from '../ipc/runtime-client/backend-desktop-host-actions'
import { createBackendNativeUiWrites } from '../ipc/runtime-client/backend-native-ui-writes'
import { createBackendShutdownCheckpointService } from '../ipc/runtime-client/backend-shutdown-checkpoint'
import { installBackendWindowGraphLifecycle } from '../ipc/runtime-client/backend-window-graph-lifecycle'
import { installBackendWorktreeVisibility } from '../ipc/runtime-client/backend-worktree-visibility'
import {
  installBackendNativeSettingsEffects,
  registerBackendUiChromeBridge
} from '../ipc/runtime-client/backend-ui-chrome-bridge'
import { createBackendCoreIpcForwarder } from '../ipc/runtime-client/backend-core-ipc-forwarding'
import { registerBackendRepoPickers } from '../ipc/repos/repo-folder-picker-handlers'
import { createBackendRuntimeForwarder } from '../ipc/runtime-client/backend-runtime-forwarding'
import { createBackendTerminalForwarder } from '../ipc/runtime-client/backend-terminal-forwarding'
import { sendToAllFullWindows } from '../window/app-window-routing'
import { createBackendWindowHostBridge } from '../window/ownership/backend-window-host-bridge'
import { appWindowList } from '../window/window-list/app-window-list-coordinator'
import { configureMacMenuDeadKeyGuard } from '../menu/macos-menu-dead-key'
import { createBackendJiraImageReader } from '../jira/attachments/backend-image-reader'
import { handleElectronProxyLogin } from '../network/electron-proxy-credentials'
import { installElectronProxyRequestGuard } from '../network/electron-proxy-request-guard'
import { applyElectronProxySettings } from '../network/proxy-settings'
import { ensureActiveOrcaProfile } from '../orca-profiles/profile-index-store'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'
import { registerSystemResumeBroadcast } from '../power/system-resume-broadcast'
import * as activation from '../window/activation/foreground-activation-policy'
import { mainWindow } from '../window/app-window-registry'
import { logStartupMilestone } from '../diagnostics/startup-diagnostics'
import { registerBackendNativeIpc } from './backend-native-ipc'
import {
  clearDesktopCoreOwnerPendingBootOnCleanQuit,
  disableDesktopCoreOwnerAfterBackendUnavailable,
  markDesktopCoreOwnerBackendReady
} from './desktop-core-owner-store'
import { updateGpuAccelerationAboutPanel } from './gpu-recovery/gpu-lifecycle'
import { mainProcessState as state } from './main-process-state'
import { abortMainProcessQuit } from './quit/main-process-quit'
import { clearClosedMainEffectDelegateState } from './main-window/closed-main-effect-delegate'
import { setBackendMainWindowLoadedListener } from './main-window/main-window-controller'
import { initializeMainProcessI18nAndMenu } from './main-window/main-process-i18n-menu'
import { installPreviewProtocolHandlers } from './preview-protocol-handlers'
import { shouldLoadRealtimeSchedulingGuard } from '../system/linux-rttime-limit'
import { setMainTelemetryForwarder } from '../telemetry/client'
import { initializeMainObservabilityAndHangReporting } from './main-observability-hang-reporting'
import { onDesktopProfileTelemetryOwnerLost } from './profile-startup/desktop-profile-instance-lock'
import type { MainProcessRuntimeLaunchOptions } from './runtime-startup/main-process-runtime-launch'
import { getWindowsNotificationAppUserModelId } from '../notifications/windows-notification-app-user-model-id'

/**
 * Starts desktop main when `ORCA_DESKTOP_CORE_OWNER=backend`: skips main's Store and runtime,
 * boots the runtime backend supervisor, forwards runtime RPC, and opens the window without waiting.
 */
export async function initializeBackendOwnedMainProcessReady(
  options: MainProcessRuntimeLaunchOptions
): Promise<void> {
  logStartupMilestone('app-ready')
  configureMacMenuDeadKeyGuard()
  activation.applyBackgroundActivationPolicy({
    serveWithoutDesktopWindow: false,
    warn: console.warn
  })
  installElectronProxyRequestGuard(session.defaultSession)
  app.on('login', (event, webContents, details, authInfo, callback) => {
    handleElectronProxyLogin(
      event,
      webContents,
      details,
      authInfo,
      callback,
      session.defaultSession
    )
    getLoadedBrowserHub()?.handleBrowserGuestLogin(event, webContents, details, authInfo, callback)
  })
  const canonicalUserDataPath = getCanonicalUserDataPath()
  preservePreviousHangDetection(canonicalUserDataPath)
  installMainThreadHangWatchdog({ userDataPath: canonicalUserDataPath })
  app.on(
    'certificate-error',
    (event, webContents, url, error, certificate, callback, isMainFrame) => {
      const hub = getLoadedBrowserHub()
      // No browser guest exists before the hub loads; reject like its unmanaged-guest path.
      if (!hub) {
        callback(false)
        return
      }
      hub.browserCertificateTrustController.handleCertificateError({
        event,
        webContents,
        url,
        error,
        certificate,
        callback,
        isMainFrame
      })
    }
  )
  const identity = state.devInstanceIdentity
  if (!identity) {
    throw new Error('Development identity is unavailable')
  }
  if (process.platform === 'win32') {
    app.setAppUserModelId(getWindowsNotificationAppUserModelId())
  }
  scheduleWindowsToastActivatorRegistration()
  app.setName(identity.appName)
  if (process.platform === 'darwin') {
    app.dock?.setBadge('')
  }
  updateGpuAccelerationAboutPanel()
  const profile = ensureActiveOrcaProfile()
  state.activeOrcaProfile = profile
  await initializeBrowserClientHostId(profile.profileDirectory)
  const nativeSettings = createDetachedNativeSettingsProjection(app.getPath('home'))
  state.nativeSettings = nativeSettings
  state.initialProxyApplicationReady = applyElectronProxySettings(
    nativeSettings.getSettings()
  ).then(
    () => {},
    () => console.warn('[proxy] Failed to apply network proxy settings')
  )
  setBrowserNetworkProxySettingsResolver(() => nativeSettings.getSettings())
  registerLazyDocPreviewGrantHandlers()
  configureBrowserHubStartup({
    orcaProfileId: profile.profile.id,
    start: async (hub) => {
      hub.browserSiteDisplayController.followZoomSettings(nativeSettings)
      hub.browserManager.setSiteDisplayController(hub.browserSiteDisplayController)
    }
  })

  let handleRuntimeControl:
    | ((method: string, params: unknown, signal?: AbortSignal) => Promise<unknown>)
    | undefined
  let mainTrackDisposed = false
  let profileTelemetryOwnerRevoked = false
  let notifyProfileOwnerRevoked: (() => void) | null = null
  const unsubscribeProfileTelemetryOwnerLost = onDesktopProfileTelemetryOwnerLost(() => {
    profileTelemetryOwnerRevoked = true
    notifyProfileOwnerRevoked?.()
  })
  const backend = new BackendSupervisor(null, {
    role: 'runtime',
    onRuntimeControl: (method, params, signal) =>
      handleRuntimeControl
        ? handleRuntimeControl(method, params, signal)
        : Promise.reject(new Error('Runtime control handler is not registered.'))
  })
  state.backend = backend
  setMainTelemetryForwarder((name, props) => {
    if (mainTrackDisposed || state.isQuitting) {
      return Promise.resolve(false)
    }
    const conn = backend.getConnectionState()
    if (!conn.connected && conn.phase !== 'starting') {
      return Promise.resolve(false)
    }
    return backend
      .callRuntimeControl(BACKEND_RUNTIME_CONTROL_INVOKE_METHOD, {
        channel: BACKEND_TELEMETRY_MAIN_TRACK_CHANNEL,
        senderId: 0,
        args: [name, props]
      })
      .then(
        (accepted) => accepted === true,
        () => false
      )
  })
  initializeMainObservabilityAndHangReporting()
  const jiraImages = createBackendJiraImageReader({
    callRuntimeControl: backend.callRuntimeControl,
    getIncarnation: () => backend.getConnectionState().incarnation
  })
  installPreviewProtocolHandlers(jiraImages.read, async (request) => {
    const { handleBackendMediaPreviewRequest } =
      await import('../media/backend-media-preview-reader')
    return handleBackendMediaPreviewRequest(request, backend.callRuntimeControl)
  })
  const forwarder = createBackendRuntimeForwarder(backend, jiraImages.recordGrants)
  const coreIpcForwarder = createBackendCoreIpcForwarder(backend, {
    trackSender: (sender) => forwarder.trackSender(sender),
    getBackendIncarnation: () => backend.getConnectionState().incarnation,
    noteAiVaultScanProgress: (scanKey, active) => forwarder.noteAiVaultScanProgress(scanKey, active)
  })
  const terminalForwarder = createBackendTerminalForwarder(backend, {
    getMainWindow: () => mainWindow() ?? undefined,
    trackSender: (sender) => forwarder.trackSender(sender)
  })
  const backendCheckpoints = createBackendShutdownCheckpointService(backend)
  const nativeUiWrites = createBackendNativeUiWrites({ nativeSettings, backend })
  const windowHostBridge = createBackendWindowHostBridge({
    backend,
    nativeSettings,
    isQuitting: () => state.isQuitting,
    onQuitAborted: abortMainProcessQuit,
    getKeybindings: () => state.core.keybindings?.getOverrides(),
    onWindowUnregistered: (windowKey) => backendCheckpoints.onWindowClosed(windowKey)
  })
  const windowListReady = appWindowList.initialize(profile.profileDirectory)
  setDesktopSettingsSnapshotHandler((next) => nativeSettings.applySettings(next))
  const disposeSettingsGetSync = registerSettingsGetSyncHandler(() => nativeSettings.getSettings())
  const disposeShutdownCheckpoint = registerRendererShutdownCheckpointHandler(backendCheckpoints)
  state.awaitPendingBackendShutdownCheckpoint = async () => {
    const [checkpoint] = await Promise.all([
      backendCheckpoints.awaitPending(),
      nativeUiWrites.flushForQuit().finally(() => nativeUiWrites.dispose())
    ])
    return checkpoint
  }
  handleRuntimeControl = forwarder.handleRuntimeControl
  forwarder.register()
  coreIpcForwarder.register()
  const disposeUiChromeBridge = registerBackendUiChromeBridge({
    coreIpcForwarder,
    nativeSettings,
    nativeUiWrites
  })
  const disposeNativeSettingsEffects = installBackendNativeSettingsEffects(nativeSettings)
  registerBackendRepoPickers(mainWindow, coreIpcForwarder)
  const disposeBackendNativeIpc = registerBackendNativeIpc({
    nativeSettings,
    canonicalUserDataPath,
    onQuit: () => app.quit(),
    onBeforeRelaunch: () => nativeUiWrites.preparePlainRestart()
  })
  // Deliver window-loaded once per connected incarnation (including during pending quit before teardown) and retry if the notify rejects.
  let mainWindowLoaded = false
  let mainWindowLoadedDisposed = false
  let currentBackendIncarnation: string | null = null
  let notifiedLoadedIncarnation: string | null = null
  let notifyingLoadedIncarnation: string | null = null
  let revokedOwnerIncarnation: string | null = null
  let revokingOwnerIncarnation: string | null = null
  let earlyOwnerRevocationSent = false
  const sendProfileOwnerRevoked = (incarnation: string | null): void => {
    void backend
      .callRuntimeControl(BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD, {
        channel: BACKEND_TELEMETRY_OWNER_REVOKED_NOTIFY_CHANNEL,
        senderId: 0,
        args: []
      })
      .then(
        () => {
          if (incarnation !== null && revokingOwnerIncarnation === incarnation) {
            revokingOwnerIncarnation = null
          }
          if (
            !mainWindowLoadedDisposed &&
            incarnation !== null &&
            currentBackendIncarnation === incarnation
          ) {
            revokedOwnerIncarnation = incarnation
          }
        },
        () => {
          if (incarnation !== null && revokingOwnerIncarnation === incarnation) {
            revokingOwnerIncarnation = null
          }
        }
      )
  }
  const deliverProfileOwnerRevokedIfReady = (): void => {
    if (mainWindowLoadedDisposed || !profileTelemetryOwnerRevoked) {
      return
    }
    const incarnation = currentBackendIncarnation
    if (!incarnation) {
      if (!earlyOwnerRevocationSent && backend.getConnectionState().phase === 'starting') {
        earlyOwnerRevocationSent = true
        sendProfileOwnerRevoked(null)
      }
      return
    }
    if (revokedOwnerIncarnation === incarnation || revokingOwnerIncarnation === incarnation) {
      return
    }
    revokingOwnerIncarnation = incarnation
    sendProfileOwnerRevoked(incarnation)
  }
  notifyProfileOwnerRevoked = deliverProfileOwnerRevokedIfReady
  deliverProfileOwnerRevokedIfReady()
  const deliverMainWindowLoadedIfReady = (): void => {
    const incarnation = currentBackendIncarnation
    if (
      mainWindowLoadedDisposed ||
      !mainWindowLoaded ||
      !incarnation ||
      notifiedLoadedIncarnation === incarnation ||
      notifyingLoadedIncarnation === incarnation
    ) {
      return
    }
    notifyingLoadedIncarnation = incarnation
    void backend
      .callRuntimeControl(BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD, {
        channel: BACKEND_TELEMETRY_MAIN_WINDOW_LOADED_NOTIFY_CHANNEL,
        senderId: 0,
        args: []
      })
      .then(
        () => {
          if (notifyingLoadedIncarnation === incarnation) {
            notifyingLoadedIncarnation = null
          }
          if (!mainWindowLoadedDisposed && currentBackendIncarnation === incarnation) {
            notifiedLoadedIncarnation = incarnation
          }
        },
        () => {
          if (notifyingLoadedIncarnation === incarnation) {
            notifyingLoadedIncarnation = null
          }
        }
      )
  }
  setBackendMainWindowLoadedListener(() => {
    mainWindowLoaded = true
    deliverMainWindowLoadedIfReady()
  })
  registerLazyWorkspaceSpaceWindowHandlers(nativeSettings, () =>
    state.core.keybindings?.getOverrides()
  )
  registerLazyPetWindowHandlers(() => Promise.resolve(nativeSettings))
  terminalForwarder.register()
  // macOS app activation skips DOM focus events, so emit the AI Vault refresh signal from main.
  const onAiVaultWindowFocus = (_event: unknown, window: BrowserWindow): void => {
    if (!window.isDestroyed()) {
      window.webContents.send('aiVault:windowFocused')
    }
  }
  const windowGraphLifecycle = installBackendWindowGraphLifecycle(backend, () =>
    visibility.invalidate()
  )
  const visibility = installBackendWorktreeVisibility(backend, windowGraphLifecycle.isLoading)
  const publishConnection = (connected: boolean, incarnation?: string | null) => {
    nativeUiWrites.onConnectionChanged(connected)
    visibility.connectionChanged(connected, forwarder.onCatalogConnectionChanged(connected))
    windowGraphLifecycle.connectionChanged(connected)
    windowHostBridge.onBackendConnectionChanged(connected, incarnation)
    currentBackendIncarnation = connected ? (incarnation ?? 'connected') : null
    deliverProfileOwnerRevokedIfReady()
    deliverMainWindowLoadedIfReady()
  }
  const initialConnection = backend.getConnectionState()
  if (initialConnection.connected) {
    markDesktopCoreOwnerBackendReady()
  }
  publishConnection(initialConnection.connected, initialConnection.incarnation)
  const unsubscribeBackendState = backend.onConnectionStateChanged((next) => {
    publishConnection(next.connected, next.incarnation)
    if (next.connected) {
      markDesktopCoreOwnerBackendReady()
    }
    if (!next.connected) {
      forwarder.clearActiveAiVaultScanProgress()
      forwarder.advancePRRefreshSequenceEpoch()
      clearClosedMainEffectDelegateState()
      state.agentAwakeService?.setStatuses([])
      if (next.unavailable && !state.isQuitting) {
        disableDesktopCoreOwnerAfterBackendUnavailable()
      }
    } else if (next.incarnation) {
      clearClosedMainEffectDelegateState()
      sendToAllFullWindows(PR_REFRESH_BACKEND_READY, next.incarnation)
      sendToAllFullWindows(AGENT_STATUS_BACKEND_READY, next.incarnation)
    }
  })
  const disposeWslSignals = forwardWslSignalsToBackend(backend, () => state.isQuitting)
  const disposePowerSignals = forwardSystemPowerSignalsToBackend(backend, () => state.isQuitting)
  state.unsubscribeSystemResumeBroadcast = registerSystemResumeBroadcast()
  app.on('browser-window-focus', onAiVaultWindowFocus)
  app.once('will-quit', () => {
    clearDesktopCoreOwnerPendingBootOnCleanQuit({
      backendUnavailable: backend.getConnectionState().unavailable
    })
    setDesktopSettingsSnapshotHandler(null)
    mainTrackDisposed = true
    setMainTelemetryForwarder(null)
    unsubscribeProfileTelemetryOwnerLost()
    mainWindowLoadedDisposed = true
    currentBackendIncarnation = null
    setBackendMainWindowLoadedListener(null)
    disposePowerSignals()
    disposeWslSignals()
    disposeUiChromeBridge()
    disposeNativeSettingsEffects()
    disposeBackendNativeIpc()
    disposeSettingsGetSync()
    disposeShutdownCheckpoint()
    jiraImages.clear()
    unsubscribeBackendState()
    windowGraphLifecycle.dispose()
    visibility.dispose()
    windowHostBridge.dispose()
    app.off('browser-window-focus', onAiVaultWindowFocus)
    terminalForwarder.dispose()
    coreIpcForwarder.dispose()
    forwarder.dispose()
  })
  app.on('activate', options.handleMacAppActivation)
  if (process.platform === 'linux' && (await shouldLoadRealtimeSchedulingGuard())) {
    const { refuseRealtimeSchedulingUnderZeroRtTime } =
      await import('./linux-runtime/linux-realtime-scheduling-guard')
    await refuseRealtimeSchedulingUnderZeroRtTime()
  }

  const i18nAndMenuReady = initializeMainProcessI18nAndMenu()
  state.mainProcessI18nReady = i18nAndMenuReady.catch(() => {})
  const [i18nResult, mainWinResult] = await Promise.allSettled([
    i18nAndMenuReady,
    nativeUiWrites.seedMainWindowPlace(windowListReady).then(() => options.openMainWindow())
  ])
  if (i18nResult.status === 'rejected') {
    throw i18nResult.reason
  }
  visibility.refresh()
  if (mainWinResult.status === 'rejected') {
    throw mainWinResult.reason
  }
  void windowHostBridge.restoreStartupWindows(mainWinResult.value, windowListReady)
}
