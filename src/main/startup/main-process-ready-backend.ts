import { followHttp1CompatibilityMode } from './native-setting-subscriptions'
import {
  type BackendBootstrap,
  BACKEND_MAIN_WINDOW_LOADED,
  BACKEND_PROFILE_OWNER
} from '#shared/backend/backend-service-constants'
import { registerBackendNotifications } from '../ipc/notifications/backend-notification-bridge'
import { app, powerMonitor, type BrowserWindow } from 'electron'
import { registerLazyMobileHandlers } from '../ipc/register-lazy-mobile-handlers'
import { BACKEND_RUNTIME_CONTROL_INVOKE_METHOD } from '#shared/backend/backend-control-lane'
import { BACKEND_TELEMETRY_MAIN_TRACK_CHANNEL } from '#shared/backend/backend-telemetry-ipc-channels'
import { installBackendBrowserRows } from '../backend-desktop/backend-browser-rows'
import { sweepOrphanedAgentBrowserSessionsIfPresent } from '../browser/agent-browser/helper-process/sweep-orphaned-sessions'
import { BackendSupervisor } from '../backend-desktop/backend-supervisor'
import { installBackendAwayStatus } from '../backend-desktop/backend-away-status'
import { initializeBrowserClientHostId } from '../browser/client-hosts/lifecycle/browser-client-host-id'
import { setBrowserNetworkProxySettingsResolver } from '../browser/sessions/proxy/browser-session-proxy'
import { setProjectProxySettingsSource } from '../browser/network/execution-routes/browser-network-proxy-settings-source'
import { createBackendProjectProxySettingsResolver } from '../network/project-proxy/project-proxy-settings-resolver'
import { createDetachedNativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { installMainThreadHangWatchdog } from '../hang-watchdog/main-thread-hang-watchdog'
import { preservePreviousHangDetection } from '../hang-watchdog/previous-hang-detection'
import { quitTeardownStartGate } from '../host/quit-teardown-start-gate'
import { installBackendServerCalls } from '../ipc/runtime-client/backend-server-calls'
import { registerLazyDocPreviewGrantHandlers } from '../ipc/register-lazy-doc-preview-grant-handlers'
import {
  registerLazyServerDownloadCopyHandlers,
  registerLazyPetWindowHandlers,
  registerLazyWorkspaceSpaceWindowHandlers
} from '../ipc/register-core-handlers/lazy-secondary-ipc-handlers'
import { createBackendProfileRecovery } from './profile-startup/backend-profile-recovery'
import { registerRendererShutdownCheckpointHandler } from '../ipc/renderer-shutdown-checkpoint'
import { registerSettingsGetSyncHandler } from '../ipc/settings/settings-get-sync-handler'
import {
  relaunchBackendProfile,
  setDesktopSettingsSnapshotHandler
} from '../ipc/runtime-client/backend-desktop-host-actions'
import { createBackendNativeUiWrites } from '../ipc/runtime-client/backend-native-ui-writes'
import {
  createBackendShutdownCheckpointService,
  flushBackendOnSessionEnd
} from '../ipc/runtime-client/backend-shutdown-checkpoint'
import {
  installBackendNativeSettingsEffects,
  registerBackendUiChromeBridge
} from '../ipc/runtime-client/backend-ui-chrome-bridge'
import { createBackendCoreIpcForwarder } from '../ipc/runtime-client/backend-core-ipc-forwarding'
import { registerBackendRepoPickers } from '../ipc/repos/repo-folder-picker-handlers'
import { createBackendRuntimeForwarder } from '../ipc/runtime-client/backend-runtime-forwarding'
import { createBackendTerminalForwarder } from '../ipc/runtime-client/backend-terminal-forwarding'
import { createBackendWindowHostBridge } from '../window/ownership/backend-window-host-bridge'
import { appWindowList } from '../window/window-list/app-window-list-coordinator'
import { configureMacMenuDeadKeyGuard } from '../menu/macos-menu-dead-key'
import { createBackendJiraImageReader } from '../jira/attachments/backend-image-reader'
import { applyElectronProxySettings } from '../network/proxy-settings'
import { startBackendDesktop } from './desktop-start-shared'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'
import * as activation from '../window/activation/foreground-activation-policy'
import { mainWindow } from '../window/app-window-registry'
import { logStartupMilestone } from '../diagnostics/startup-diagnostics'
import { installBackendPluginHost } from '../backend-desktop/backend-plugin-host'
import { registerBackendNativeIpc } from './backend-native-ipc'
import { startBackendBrowserStartup } from './backend-browser-startup'
import { scheduleBackendUpdates } from './backend-updates'
import { startBackendTeamCapabilities } from './backend-team-capabilities'
import { installBackendTrayAndQuit } from './backend-tray-and-quit'
import { clearDesktopCoreOwnerPendingBootOnCleanQuit } from './desktop-core-owner-store'
import { mainProcessState as state } from './main-process-state'
import { abortMainProcessQuit } from './quit/main-process-quit'
import {
  MainWindowSetupQuitError,
  setBackendMainWindowLoadedListener
} from './main-window/main-window-controller'
import { initializeMainProcessI18nAndMenu } from './main-window/main-process-i18n-menu'
import { installPreviewProtocolHandlers } from './preview-protocol-handlers'
import { shouldLoadRealtimeSchedulingGuard } from '../system/linux-rttime-limit'
import { setMainTelemetryForwarder } from '../telemetry/client'
import { initializeMainObservabilityAndHangReporting } from './main-observability-hang-reporting'
import { createBackendProfileTelemetryOwnerSync } from './profile-startup/desktop-profile-instance-lock'
import type { MainProcessRuntimeLaunchOptions } from './runtime-startup/main-process-runtime-launch'
import {
  installBackendAppIdentityAndCertificates,
  installBackendSessionLoginGuard
} from './backend-app-session'
import { installBackendConnectionLifecycle } from './backend-connection-lifecycle'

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
  installBackendSessionLoginGuard()
  const canonicalUserDataPath = getCanonicalUserDataPath()
  preservePreviousHangDetection(canonicalUserDataPath)
  const hangWatchdog = installMainThreadHangWatchdog({ userDataPath: canonicalUserDataPath })
  installBackendAppIdentityAndCertificates()
  const firstWindowOpen = Promise.withResolvers<void>()
  const profile = await startBackendDesktop(canonicalUserDataPath, firstWindowOpen.promise)
  // The backend can serve paired layout writes before the primary window opens.
  const windowListReady = appWindowList.initialize(profile.profileDirectory)
  await Promise.all([
    startBackendTeamCapabilities(getProfileUserDataPath(), profile.profile),
    initializeBrowserClientHostId(profile.profileDirectory),
    windowListReady
  ])
  if (quitTeardownStartGate.hasStarted()) {
    return
  }
  let stopHttp1Sync: (() => void) | undefined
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
  let mainTrackDisposed = false
  let readPluginShortcuts: (() => BackendBootstrap['pluginShortcuts']) | undefined
  let readWindowRestore:
    | ReturnType<typeof createBackendWindowHostBridge>['readWindowRestore']
    | undefined
  const recovery = createBackendProfileRecovery(relaunchBackendProfile)
  const backend: BackendSupervisor = new BackendSupervisor(null, {
    deferRestart: recovery.deferRestart,
    role: 'runtime',
    readTerminalViewAttributes: () => terminalForwarder.readTerminalViewAttributes(),
    readWindowRestore: () => readWindowRestore?.(),
    readPluginShortcuts: () => readPluginShortcuts?.(),
    onRuntimeControl: (method, params, signal) =>
      handleRuntimeControl
        ? handleRuntimeControl(method, params, signal)
        : Promise.reject(new Error('Runtime control handler is not registered.'))
  })
  state.backend = backend
  // Browser profiles materialize in main; resolve per-project proxies through the backend store.
  setProjectProxySettingsSource(
    createBackendProjectProxySettingsResolver(backend.callRuntimeControl)
  )
  powerMonitor.on('shutdown', () => flushBackendOnSessionEnd(backend))
  const disposeAwayStatus = installBackendAwayStatus(backend)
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
  const snapshot = Promise.withResolvers<void>()
  const notifications = registerBackendNotifications(nativeSettings, backend)
  const backendTrayAndQuit = installBackendTrayAndQuit({ backend, nativeSettings, hangWatchdog })
  const disposeSettingsGetSync = registerSettingsGetSyncHandler(() => nativeSettings.getSettings())
  const disposeShutdownCheckpoint = registerRendererShutdownCheckpointHandler(
    backendCheckpoints,
    () => recovery.deferRestart() || backend.hasGivenUp()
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
    nativeSettings,
    canonicalUserDataPath,
    onQuit: () => app.quit(),
    onBeforeRelaunch: (reason) => nativeUiWrites.preparePlainRestart(undefined, reason),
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
        stopHttp1Sync ??= followHttp1CompatibilityMode(
          nativeSettings,
          canonicalUserDataPath,
          profile.profile.id
        )
        hydrateKeybindings(next)
        notifications.settingsReady()
        backendBrowser.onSettingsSnapshot(next)
        backendTrayAndQuit.onSettingsSnapshot(next)
      })
    }
  })
  // The first load has its own RPC budget so a full renderer queue cannot drop it.
  let mainWindowLoaded = false
  let currentBackendIncarnation: string | null = null
  let notifiedLoadedIncarnation: string | null = null
  const profileOwnerSync = createBackendProfileTelemetryOwnerSync((owned) => {
    void backend.callRuntimeControl(BACKEND_PROFILE_OWNER, owned).catch((error) => {
      console.warn('[telemetry] Profile ownership connection lost', error)
    })
  })
  const deliverMainWindowLoadedIfReady = (): void => {
    const incarnation = currentBackendIncarnation
    if (!mainWindowLoaded || !incarnation || notifiedLoadedIncarnation === incarnation) {
      return
    }
    notifiedLoadedIncarnation = incarnation
    void backend.callRuntimeControl(BACKEND_MAIN_WINDOW_LOADED, null).catch(() => {
      if (notifiedLoadedIncarnation === incarnation) {
        notifiedLoadedIncarnation = null
      }
    })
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
  const {
    windowGraphLifecycle,
    visibility,
    appearanceConnectionChanged,
    unregisterQuit,
    unsubscribeInstall,
    unsubscribeMacQuit,
    unsubscribeBackendState,
    disposeFocusAndWslSignals,
    disposePowerSignals
  } = installBackendConnectionLifecycle({
    backend,
    profileId: profile.profile.id,
    recovery,
    forwarder,
    coreIpcForwarder,
    terminalForwarder,
    nativeUiWrites,
    notifications,
    backendBrowser,
    browserRows,
    windowHostBridge,
    onIncarnationChanged: (connected, incarnation) => {
      currentBackendIncarnation = connected ? (incarnation ?? 'connected') : null
      profileOwnerSync.onConnectionChanged(connected, incarnation)
      deliverMainWindowLoadedIfReady()
    }
  })
  app.on('browser-window-focus', onAiVaultWindowFocus)
  app.once('will-quit', () => {
    clearDesktopCoreOwnerPendingBootOnCleanQuit({
      backendUnavailable: backend.getConnectionState().unavailable
    })
    setDesktopSettingsSnapshotHandler(null)
    setProjectProxySettingsSource(null)
    browserRows.dispose()
    mainTrackDisposed = true
    setMainTelemetryForwarder(null)
    profileOwnerSync.dispose()
    notifications.dispose()
    currentBackendIncarnation = null
    setBackendMainWindowLoadedListener(null)
    backendBrowser.dispose()
    backendTrayAndQuit.dispose()
    disposePowerSignals()
    disposeFocusAndWslSignals()
    appearanceConnectionChanged(false)
    disposeUiChromeBridge()
    stopHttp1Sync?.()
    disposeNativeSettingsEffects()
    disposeBackendNativeIpc()
    disposeSettingsGetSync()
    disposeShutdownCheckpoint()
    jiraImages.clear()
    unregisterQuit()
    unsubscribeInstall()
    unsubscribeMacQuit()
    unsubscribeBackendState()
    disposeAwayStatus()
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
    ])
      .then(async () => {
        if (quitTeardownStartGate.hasStarted()) {
          return null
        }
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
      .finally(firstWindowOpen.resolve)
  ])
  if (i18nResult.status === 'rejected') {
    throw i18nResult.reason
  }
  if (mainWinResult.status === 'rejected') {
    if (mainWinResult.reason instanceof MainWindowSetupQuitError) {
      return
    }
    throw mainWinResult.reason
  }
  if (!mainWinResult.value || quitTeardownStartGate.hasStarted()) {
    return
  }
  visibility.refresh()
  notifications.windowReady(mainWinResult.value)
  void windowHostBridge.restoreStartupWindows(mainWinResult.value, windowListReady)
}
