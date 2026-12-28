import type { BackendBootstrap } from '#shared/backend/backend-service-constants'
import { registerBackendNotifications } from '../ipc/notifications/backend-notification-bridge'
import { app, powerMonitor, session, type BrowserWindow } from 'electron'
import { registerLazyMobileHandlers } from '../ipc/register-lazy-mobile-handlers'
import { publishDesktopRelayStatus } from './cloud-startup/main-process-relay-status'
import { installBackendServerCalls } from '../ipc/runtime-client/backend-server-calls'
import { AGENT_STATUS_BACKEND_READY } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD
} from '#shared/backend/backend-control-lane'
import {
  BACKEND_TELEMETRY_MAIN_TRACK_CHANNEL,
  BACKEND_TELEMETRY_MAIN_WINDOW_LOADED_NOTIFY_CHANNEL,
  BACKEND_TELEMETRY_PROFILE_OWNER_NOTIFY_CHANNEL
} from '#shared/backend/backend-telemetry-ipc-channels'
import { PR_REFRESH_BACKEND_READY } from '../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import { installBackendBrowserRows } from '../backend-desktop/backend-browser-rows'
import { sweepOrphanedAgentBrowserSessionsIfPresent } from '../browser/agent-browser/helper-process/sweep-orphaned-sessions'
import { BackendSupervisor } from '../backend-desktop/backend-supervisor'
import { initializeBrowserClientHostId } from '../browser/client-hosts/lifecycle/browser-client-host-id'
import { getLoadedBrowserHub } from '../browser/hub/browser-hub-loader'
import { setBrowserNetworkProxySettingsResolver } from '../browser/sessions/proxy/browser-session-proxy'
import { createDetachedNativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { installMainThreadHangWatchdog } from '../hang-watchdog/main-thread-hang-watchdog'
import { preservePreviousHangDetection } from '../hang-watchdog/previous-hang-detection'
import { registerLazyDocPreviewGrantHandlers } from '../ipc/register-lazy-doc-preview-grant-handlers'
import {
  registerLazyServerDownloadCopyHandlers,
  registerLazyPetWindowHandlers,
  registerLazyWorkspaceSpaceWindowHandlers
} from '../ipc/register-core-handlers/lazy-secondary-ipc-handlers'
import { quitAttemptCoordinator } from '../window/quit-attempt-coordinator'
import { deferredMacQuitCancelled, updateInstallAborted } from '../updater/updater-service-slot'
import {
  backendLossRecovery,
  createBackendProfileRecovery
} from './profile-startup/backend-profile-recovery'
import { isQuittingOrUpdating } from './quit/installed-bundle-restart'
import { registerRendererShutdownCheckpointHandler } from '../ipc/renderer-shutdown-checkpoint'
import { registerSettingsGetSyncHandler } from '../ipc/settings/settings-get-sync-handler'
import { scheduleWindowsToastActivatorRegistration } from '../ipc/notifications/windows-toast-activator-registration'
import {
  relaunchBackendProfile,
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
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'
import { warmDesktopIdleMonitor } from '../notifications/desktop-away-state'
import { registerSystemResumeBroadcast } from '../power/system-resume-broadcast'
import * as activation from '../window/activation/foreground-activation-policy'
import { mainWindow } from '../window/app-window-registry'
import { logStartupMilestone } from '../diagnostics/startup-diagnostics'
import { installBackendPluginHost } from '../backend-desktop/backend-plugin-host'
import { registerBackendNativeIpc } from './backend-native-ipc'
import { startBackendBrowserStartup } from './backend-browser-startup'
import { scheduleBackendUpdates } from './backend-updates'
import { startBackendTeamCapabilities } from './backend-team-capabilities'
import { installBackendTrayAndQuit } from './backend-tray-and-quit'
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
import { createBackendProfileTelemetryOwnerSync } from './profile-startup/desktop-profile-instance-lock'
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
  const hangWatchdog = installMainThreadHangWatchdog({ userDataPath: canonicalUserDataPath })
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
  await Promise.all([
    startBackendTeamCapabilities(getProfileUserDataPath(), profile.profile),
    initializeBrowserClientHostId(profile.profileDirectory)
  ])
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

  let handleRuntimeControl:
    | ((method: string, params: unknown, signal?: AbortSignal) => Promise<unknown>)
    | undefined
  let readPluginShortcuts: (() => BackendBootstrap['pluginShortcuts']) | undefined
  let readWindowRestore:
    | ReturnType<typeof createBackendWindowHostBridge>['readWindowRestore']
    | undefined
  let mainTrackDisposed = false
  const recovery = createBackendProfileRecovery(relaunchBackendProfile)
  const backend = new BackendSupervisor(null, {
    deferRestart: recovery.deferRestart,
    role: 'runtime',
    readWindowRestore: () => readWindowRestore?.(),
    readPluginShortcuts: () => readPluginShortcuts?.(),
    onRuntimeControl: (method, params, signal) =>
      handleRuntimeControl
        ? handleRuntimeControl(method, params, signal)
        : Promise.reject(new Error('Runtime control handler is not registered.'))
  })
  state.backend = backend
  const backendBrowser = startBackendBrowserStartup({
    orcaProfileId: profile.profile.id,
    profileDirectory: profile.profileDirectory,
    nativeSettings,
    backend
  })
  const browserRows = installBackendBrowserRows(backend, () => state.agentBrowserBridge)
  void sweepOrphanedAgentBrowserSessionsIfPresent(app.getPath('userData'), async () =>
    (await import('../backend-desktop/backend-browser-command-host')).ensureDesktopBrowserBridge()
  )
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
  const pluginHost = installBackendPluginHost(backend, nativeSettings)
  const forwarder = createBackendRuntimeForwarder(
    backend,
    jiraImages.recordGrants,
    pluginHost.handle
  )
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
  readWindowRestore = windowHostBridge.readWindowRestore
  const windowListReady = appWindowList.initialize(profile.profileDirectory)
  const notifications = registerBackendNotifications(nativeSettings, backend)
  const snapshot = Promise.withResolvers<void>()
  const backendTrayAndQuit = installBackendTrayAndQuit({ backend, nativeSettings, hangWatchdog })
  const disposeSettingsGetSync = registerSettingsGetSyncHandler(() => nativeSettings.getSettings())
  const disposeShutdownCheckpoint = registerRendererShutdownCheckpointHandler(
    backendCheckpoints,
    () => recovery.deferRestart() || backend.getConnectionState().phase === 'stopped'
  )
  state.awaitPendingBackendShutdownCheckpoint = async () => {
    const [checkpoint] = await Promise.all([
      backendCheckpoints.awaitPending(),
      nativeUiWrites.flushForQuit().finally(() => nativeUiWrites.dispose())
    ])
    return checkpoint
  }
  handleRuntimeControl = installBackendServerCalls(backend, forwarder.handleRuntimeControl)
  registerLazyServerDownloadCopyHandlers()
  forwarder.register()
  registerLazyMobileHandlers()
  coreIpcForwarder.register()
  const disposeUiChromeBridge = registerBackendUiChromeBridge({
    coreIpcForwarder,
    nativeSettings,
    nativeUiWrites
  })
  const disposeNativeSettingsEffects = installBackendNativeSettingsEffects(nativeSettings)
  registerBackendRepoPickers(mainWindow, coreIpcForwarder)
  const disposeBackendNativeIpc = registerBackendNativeIpc({
    backend,
    nativeSettings,
    canonicalUserDataPath,
    onQuit: () => app.quit(),
    onBeforeRelaunch: () => nativeUiWrites.preparePlainRestart(),
    registerPluginShortcuts: (read) => {
      readPluginShortcuts = read
    },
    registerFirstSettingsSnapshot: (hydrateKeybindings) => {
      setDesktopSettingsSnapshotHandler((next, updateUi) => {
        nativeSettings.applySettings(next)
        if (updateUi) {
          nativeUiWrites.applyIncomingUi({ ...nativeSettings.getUI(), ...updateUi })
          snapshot.resolve()
        }
        hydrateKeybindings(next)
        notifications.settingsReady()
        backendBrowser.onSettingsSnapshot(next)
        backendTrayAndQuit.onSettingsSnapshot(next)
      })
    }
  })
  // Deliver window-loaded once per connected incarnation (including during pending quit before teardown) and retry if the notify rejects.
  let mainWindowLoaded = false
  let mainWindowLoadedDisposed = false
  let currentBackendIncarnation: string | null = null
  let notifiedLoadedIncarnation: string | null = null
  let notifyingLoadedIncarnation: string | null = null
  const profileOwnerSync = createBackendProfileTelemetryOwnerSync((owned) => {
    void backend
      .callRuntimeControl(BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD, {
        channel: BACKEND_TELEMETRY_PROFILE_OWNER_NOTIFY_CHANNEL,
        senderId: 0,
        args: [owned]
      })
      .catch(() => {})
  })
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
    backendBrowser.onBackendConnectionChanged(connected)
    notifications.connectionChanged(connected)
    browserRows.connectionChanged(connected)
    visibility.connectionChanged(connected, forwarder.onCatalogConnectionChanged(connected))
    windowGraphLifecycle.connectionChanged(connected)
    windowHostBridge.onBackendConnectionChanged(connected, incarnation)
    currentBackendIncarnation = connected ? (incarnation ?? 'connected') : null
    profileOwnerSync.onConnectionChanged(connected, incarnation)
    deliverMainWindowLoadedIfReady()
  }
  const initialConnection = backend.getConnectionState()
  if (initialConnection.connected) {
    markDesktopCoreOwnerBackendReady()
  }
  publishConnection(initialConnection.connected, initialConnection.incarnation)
  const resumeAfterVeto = (): void => {
    if (!isQuittingOrUpdating()) {
      recovery.onQuitAborted(backend)
    }
  }
  const unregisterQuit = quitAttemptCoordinator.registerParticipant({
    onQuitAttemptAborted: resumeAfterVeto
  })
  const unsubscribeInstall = updateInstallAborted.subscribe(resumeAfterVeto)
  const unsubscribeMacQuit = deferredMacQuitCancelled.subscribe(resumeAfterVeto)
  const unsubscribeBackendState = backend.onConnectionStateChanged((next) => {
    if (!next.connected) {
      publishDesktopRelayStatus('offline')
    }
    if (next.phase === 'reconnecting' || next.phase === 'unavailable') {
      const reason = backendLossRecovery(getProfileUserDataPath(), profile.profile.id)
      if (recovery.onLoss(backend, reason, isQuittingOrUpdating())) {
        return
      }
    }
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
      sendToAllFullWindows('mobile:devicesChanged')
      sendToAllFullWindows(AGENT_STATUS_BACKEND_READY, next.incarnation)
    }
  })
  const disposeWslSignals = forwardWslSignalsToBackend(backend, () => state.isQuitting)
  const disposePowerSignals = forwardSystemPowerSignalsToBackend(backend, () => state.isQuitting)
  state.unsubscribeSystemResumeBroadcast = registerSystemResumeBroadcast()
  warmDesktopIdleMonitor(powerMonitor)
  app.on('browser-window-focus', onAiVaultWindowFocus)
  app.once('will-quit', () => {
    clearDesktopCoreOwnerPendingBootOnCleanQuit({
      backendUnavailable: backend.getConnectionState().unavailable
    })
    setDesktopSettingsSnapshotHandler(null)
    mainTrackDisposed = true
    setMainTelemetryForwarder(null)
    profileOwnerSync.dispose()
    mainWindowLoadedDisposed = true
    currentBackendIncarnation = null
    setBackendMainWindowLoadedListener(null)
    browserRows.dispose()
    backendBrowser.dispose()
    notifications.dispose()
    backendTrayAndQuit.dispose()
    disposePowerSignals()
    disposeWslSignals()
    disposeUiChromeBridge()
    disposeNativeSettingsEffects()
    disposeBackendNativeIpc()
    disposeSettingsGetSync()
    disposeShutdownCheckpoint()
    jiraImages.clear()
    unregisterQuit()
    unsubscribeInstall()
    unsubscribeMacQuit()
    unsubscribeBackendState()
    windowGraphLifecycle.dispose()
    visibility.dispose()
    windowHostBridge.dispose()
    app.off('browser-window-focus', onAiVaultWindowFocus)
    terminalForwarder.dispose()
    coreIpcForwarder.dispose()
    pluginHost.dispose()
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
    Promise.all([
      backendBrowser.ensureLocalHubStartedBeforeWindow(),
      nativeUiWrites.seedMainWindowPlace(windowListReady)
    ]).then(async () => {
      const window = await options.openMainWindow()
      scheduleBackendUpdates(window, {
        backend,
        nativeSettings,
        nativeUiWrites,
        backendCheckpoints,
        snapshotReady: snapshot.promise
      })
      return window
    })
  ])
  if (i18nResult.status === 'rejected') {
    throw i18nResult.reason
  }
  visibility.refresh()
  if (mainWinResult.status === 'rejected') {
    throw mainWinResult.reason
  }
  notifications.windowReady(mainWinResult.value)
  void windowHostBridge.restoreStartupWindows(mainWinResult.value, windowListReady)
}
