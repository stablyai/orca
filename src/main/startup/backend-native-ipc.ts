import { isDeepStrictEqual } from 'node:util'
import type { BackendBootstrap } from '#shared/backend/backend-service-constants'
import { installServeSimControlOriginPolicy } from '../emulator/serve-sim-control-origin'
import { app, BrowserWindow, ipcMain, session } from 'electron'
import { normalizeComputerAwakeMode } from '../../shared/app-lifecycle/computer-awake-mode'
import { broadcastToAllWindows } from '../host/full-window-broadcast-port'
import { FILESYSTEM_DOWNLOAD_CHANNELS } from '../../shared/backend/backend-filesystem-ipc-channels'
import { hiddenKeybindingActionIds } from '../../shared/keybindings/hidden-actions'
import { getUnavailableKeybindingActionIds } from '../../shared/keybindings/keybinding-feature-gates'
import {
  createDefaultLocalOrcaProfile,
  type OrcaProfileListResult
} from '../../shared/orca-profiles/orca-profiles'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../shared/orca-profiles/orca-cloud-team-policy'
import { areFloatingWorkspaceShortcutsActive } from '../../shared/settings/floating-workspace-cohort'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { whenBrowserHubLoaded } from '../browser/hub/browser-hub-loader'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { CrashReportStore } from '../crash-reporting/reports/crash-report-store'
import {
  BROWSER_HUB_IPC_CHANNELS,
  registerLazyBrowserHubHandlers
} from '../ipc/browser/lazy-browser-hub-ipc'
import {
  CRASH_REPORTING_IPC_CHANNELS,
  registerLazyCrashReportingHandlers
} from '../ipc/crash-reporting/lazy-crash-reporting-handlers'
import { createDownloadSessionContext } from '../ipc/filesystem/filesystem-handler-context'
import { registerLazyFilesystemSecondaryHandlers } from '../ipc/filesystem/lazy-filesystem-secondary-handlers'
import { registerLazyIpcHandleGroup } from '../ipc/lazy-ipc-handle-group'
import {
  SPEECH_MEDIA_PAUSE_IPC_CHANNELS,
  registerLazySpeechMediaPauseHandlers
} from '../ipc/lazy-speech-media-pause-handlers'
import {
  KEYBINDINGS_IPC_CHANNELS,
  registerLazyKeybindingHandlers
} from '../ipc/lazy-keybindings-handlers'
import { registerFloatingWorkspacePickers } from '../ipc/app'
import { setBunAotRuntimePrestageHandler } from '../bun-runtime/bun-aot-runtime-lifecycle'
import { createBackendDesktopCoreCalls } from '../ipc/runtime-client/backend-core-calls'
import {
  PET_IPC_CHANNELS,
  EXPORT_IPC_CHANNELS,
  FEEDBACK_IPC_CHANNELS,
  registerLazyPetHandlers,
  registerLazyExportHandlers,
  registerLazyFeedbackHandlers
} from '../ipc/register-core-handlers/lazy-rare-ipc-handlers'
import {
  GOOGLE_SETUP_IPC_CHANNELS,
  TERMINAL_RENDER_DESYNC_EVIDENCE_IPC_CHANNELS,
  registerLazyGoogleSetupHandlers,
  registerLazyTerminalRenderDesyncEvidenceHandlers
} from '../ipc/register-core-handlers/lazy-secondary-ipc-handlers'
import {
  CUSTOM_APP_ICON_CHANNELS,
  SETTINGS_IMPORT_CHANNELS,
  registerLazySettingsImportAndAppIconHandlers
} from '../ipc/settings/lazy-settings-import-and-app-icon-ipc'
import { registerNativeAppHandlers } from '../ipc/native-app-handlers'
import { routeAppRestartRequest } from '../ipc/renderer-requests/app-restart-request'
import { isFullTrustRendererSender } from '../ipc/renderer-requests/main-renderer-sender-trust'
import {
  COMPUTER_USE_PERMISSION_CHANNELS,
  DIAGNOSTICS_CHANNELS,
  registerLazyDiagnosticsHandlers,
  registerLazyComputerUsePermissionHandlers,
  DEVELOPER_PERMISSION_CHANNELS,
  registerLazyDeveloperPermissionHandlers
} from '../ipc/register-core-handlers/lazy-account-and-diagnostic-ipc-handlers'
import {
  OAUTH_LOOPBACK_IPC_CHANNELS,
  registerLazyOauthLoopbackHandlers,
  CLI_IPC_CHANNELS,
  DASHBOARD_POPOUT_IPC_CHANNELS,
  registerLazyDashboardHandlers,
  registerLazyCliHandlers
} from '../ipc/register-core-handlers/lazy-setup-ipc-handlers'
import { registerDictationScreenAwakeHandler } from '../ipc/dictation-screen-awake'
import { registerNativeUIHandlers } from '../ipc/ui'
import { registerLazyNativeChatFrameCaptureHandler } from '../window/capture/lazy-native-chat-frame-capture'
import {
  NON_WINDOWS_ALL_CHANNELS,
  registerNonWindowsWslIpcStubs
} from '../ipc/wsl/non-windows-wsl-ipc-stubs'
import { installFloatingWorkspaceKeybindingSync } from '../keybindings/floating-workspace-keybinding-sync'
import { KeybindingService } from '../keybindings/keybinding-service'
import { onTeamFeatureBlockChanged } from '../orca-profiles/cloud-auth/active-team-capabilities'
import { AgentAwakeService } from '../power/agent-awake-service'
import { isKeepAwakeBlockedByTeam } from '../power/keep-awake-team-policy'
import {
  registerUpdaterHandlers,
  UPDATER_IPC_CHANNELS
} from '../updater/lifecycle/updater-ipc-handlers'
import { applyAutomaticUpdatesSetting } from '../updater/updater-service-slot'
import { setCoreDiagnosticsReader } from '../observability/index'
import { registerBackendDesktopActions } from './backend-desktop-actions'
import { mainProcessState as state } from './main-process-state'
import { restartApp } from './quit/app-relaunch'

export type RegisterBackendNativeIpcOptions = {
  nativeSettings: NativeSettingsProjection
  canonicalUserDataPath: string
  profileUserDataPath?: string
  homePath?: string
  onQuit?: () => void
  onBeforeRelaunch?: (reason?: 'windows-administrator') => void | Promise<void>
  registerPluginShortcuts?: (read: () => BackendBootstrap['pluginShortcuts']) => void
  registerFirstSettingsSnapshot?: (listener: (settings: Readonly<GlobalSettings>) => void) => void
}

const NATIVE_MEMORY_IPC_CHANNELS = [
  'memory:resourceWindowVisible',
  'memory:countHiddenBrowserPages'
] as const
const DIRECT_NATIVE_CHANNELS = [
  'runtimeEnvironments:browserClientHostViewer',
  ...PET_IPC_CHANNELS,
  ...EXPORT_IPC_CHANNELS,
  ...FEEDBACK_IPC_CHANNELS,
  ...GOOGLE_SETUP_IPC_CHANNELS,
  ...TERMINAL_RENDER_DESYNC_EVIDENCE_IPC_CHANNELS,
  ...DIAGNOSTICS_CHANNELS,
  ...COMPUTER_USE_PERMISSION_CHANNELS,
  ...OAUTH_LOOPBACK_IPC_CHANNELS,
  'diagnostics:readFrameWindowState',
  'app:pickFloatingMarkdownDocument',
  'app:pickFloatingWorkspaceDirectory',
  'agentAwake:getStatus',
  'agentAwake:needsScreenOn',
  'app:relaunch',
  'app:restart',
  ...(process.platform === 'win32' ? ['app:restartAsAdministrator'] : []),
  'orcaProfiles:list',
  'settings:listFonts',
  ...NATIVE_MEMORY_IPC_CHANNELS
] as const

function removeHandlers(channels: readonly string[]): void {
  for (const channel of channels) {
    ipcMain.removeHandler?.(channel)
  }
}

async function readOrcaProfileListResult(
  profileUserDataPath?: string
): Promise<OrcaProfileListResult> {
  const [
    { readFile },
    { normalizeProfileIndex },
    { getOrcaProfileIndexPath },
    { isMultiProfileUiEnabled }
  ] = await Promise.all([
    import('node:fs/promises'),
    import('../orca-profiles/profile-index-schema'),
    import('../orca-profiles/profile-storage-paths'),
    import('../orca-profiles/profile-ui-scope')
  ])
  const indexPath = getOrcaProfileIndexPath(profileUserDataPath)
  const readIndex = (file: string) =>
    readFile(file, 'utf8')
      .then((raw) => normalizeProfileIndex(JSON.parse(raw)))
      .catch(() => null)
  const index =
    (await readIndex(indexPath)) ??
    (await readIndex(`${indexPath}.bak`)) ??
    state.activeOrcaProfile?.index
  const fallback = index ? null : createDefaultLocalOrcaProfile(Date.now())
  return {
    activeProfileId: index?.activeProfileId ?? fallback!.id,
    profiles: index?.profiles ?? [fallback!],
    multiProfileUi: isMultiProfileUiEnabled()
  }
}

/**
 * Registers Store-free OS/Electron-native IPC handlers on Electron main for backend-owned mode.
 * All heavy subsystems stay lazy so cold startup in main-process-ready-backend does not regress.
 */
export function registerBackendNativeIpc(options: RegisterBackendNativeIpcOptions): () => void {
  const { nativeSettings, canonicalUserDataPath } = options
  let disposed = false

  installServeSimControlOriginPolicy(
    session.defaultSession,
    app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL
  )
  registerLazyBrowserHubHandlers((hub, registrar) =>
    hub.registerBrowserHandlers(nativeSettings, registrar)
  )
  const unsubscribeBrowserKeybindings = whenBrowserHubLoaded(({ browserManager }) => {
    browserManager.setSettingsResolver(() => ({
      keybindings: state.core.keybindings?.getOverrides(),
      floatingWorkspaceShortcutsActive:
        state.core.keybindings?.committedFloatingWorkspaceShortcutsActive()
    }))
  })

  removeHandlers([
    ...DIRECT_NATIVE_CHANNELS,
    ...KEYBINDINGS_IPC_CHANNELS,
    ...CLI_IPC_CHANNELS,
    ...DASHBOARD_POPOUT_IPC_CHANNELS,
    ...DEVELOPER_PERMISSION_CHANNELS,
    ...SPEECH_MEDIA_PAUSE_IPC_CHANNELS
  ])

  const initialSettings = nativeSettings.getSettings()
  const createKeybindings = (settings = initialSettings) =>
    new KeybindingService({
      homePath: options.homePath ?? app.getPath('home'),
      getLegacyOverrides: () => nativeSettings.getSettings().keybindings,
      legacyTabSwitchDefaults: settings.tabSwitchKeybindingSeed === 'legacy',
      legacySearchDefaults:
        (process.platform === 'darwin'
          ? settings.searchKeybindingSeed
          : settings.nonMacSearchKeybindingSeed) === 'legacy',
      getFloatingWorkspaceShortcutsActive: () =>
        areFloatingWorkspaceShortcutsActive(nativeSettings.getSettings()),
      getUnavailableActionIds: () =>
        getUnavailableKeybindingActionIds(nativeSettings.getSettings()),
      getHiddenActionIds: () => hiddenKeybindingActionIds(nativeSettings.getSettings())
    })
  let keybindings = createKeybindings()
  state.core.keybindings = keybindings
  const { backend } = state
  const coreCalls = createBackendDesktopCoreCalls(backend)
  let unsubscribeFloatingKeybindingSync: (() => void) | undefined
  let sent: BackendBootstrap['pluginShortcuts']
  const readShortcuts = () => ({
    overrides: keybindings.getOverrides(),
    floating: keybindings.committedFloatingWorkspaceShortcutsActive()
  })
  options.registerPluginShortcuts?.(() => {
    sent = readShortcuts()
    // Before the first profile snapshot only the core knows whether floating shortcuts are active.
    return unsubscribeFloatingKeybindingSync ? sent : { overrides: sent.overrides }
  })
  let shortcutRetry: ReturnType<typeof setTimeout> | undefined
  const syncPluginShortcuts = (delay = 1_000): void => {
    clearTimeout(shortcutRetry)
    if (disposed || !backend?.getConnectionState().connected) {
      return
    }
    const current = readShortcuts()
    if (isDeepStrictEqual(current, sent)) {
      return
    }
    sent = current
    void coreCalls
      .setPluginShortcuts(current.overrides, current.floating)
      .catch((error: unknown) => {
        if (!disposed && sent === current) {
          sent = undefined
          shortcutRetry = setTimeout(() => syncPluginShortcuts(Math.min(delay * 2, 30_000)), delay)
        }
        console.warn('[plugins] shortcut sync failed:', error)
      })
  }
  let connected = backend?.getConnectionState().connected ?? false
  let hadConnection = connected
  if (connected) {
    syncPluginShortcuts()
  }
  const unsubscribePluginShortcuts = backend?.onConnectionStateChanged((next) => {
    if (next.connected && !connected) {
      syncPluginShortcuts()
      if (hadConnection) {
        broadcastToAllWindows('plugins:changed', {
          contentPacksChanged: true,
          requiredPluginFailuresChanged: true
        })
      }
      hadConnection = true
    }
    connected = next.connected
  })
  registerLazyKeybindingHandlers(keybindings, syncPluginShortcuts)
  const syncFloating = () =>
    installFloatingWorkspaceKeybindingSync({
      store: nativeSettings,
      keybindings,
      onChanged: syncPluginShortcuts
    })

  const computerAwakeModeOf = (settings = initialSettings) =>
    normalizeComputerAwakeMode(settings.computerAwakeMode, settings.keepComputerAwakeWhileAgentsRun)
  const agentAwakeService = new AgentAwakeService()
  state.agentAwakeService = agentAwakeService
  agentAwakeService.setBlockedByTeam(isKeepAwakeBlockedByTeam())
  agentAwakeService.setKeepScreenOn(initialSettings.keepScreenOn === true)
  agentAwakeService.setMode(computerAwakeModeOf())
  agentAwakeService.setStatuses([])
  const unsubscribeKeepAwakePolicy = onTeamFeatureBlockChanged(
    ORCA_CLOUD_TEAM_POLICY_FLAGS.keepAwake,
    (blocked) => agentAwakeService.setBlockedByTeam(blocked)
  )
  ipcMain.handle('agentAwake:getStatus', () => agentAwakeService.getStatus())
  ipcMain.handle('agentAwake:needsScreenOn', () => agentAwakeService.needsScreenOn())
  const unsubscribeAgentAwakeChanged = agentAwakeService.subscribe((status) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send('agentAwake:changed', status)
      }
    }
  })

  const crashReports = (state.crashReports ??= CrashReportStore.fromUserData(canonicalUserDataPath))
  registerLazyCrashReportingHandlers(crashReports)
  registerUpdaterHandlers()
  const hydrateKeybindings = (settings: Readonly<GlobalSettings>): void => {
    if (unsubscribeFloatingKeybindingSync || disposed) {
      return
    }
    const prevOverrides = JSON.stringify(keybindings.getOverrides())
    const prevFloating = keybindings.committedFloatingWorkspaceShortcutsActive()
    keybindings = createKeybindings(settings)
    state.core.keybindings = keybindings
    removeHandlers(KEYBINDINGS_IPC_CHANNELS)
    registerLazyKeybindingHandlers(keybindings, syncPluginShortcuts)
    unsubscribeFloatingKeybindingSync = syncFloating()
    syncPluginShortcuts()
    const next = keybindings.getSnapshot()
    if (
      prevFloating !== next.floatingWorkspaceShortcutsActive ||
      JSON.stringify(keybindings.getOverrides()) !== prevOverrides
    ) {
      void import('../keybindings/keybindings-broadcast')
        .then(({ broadcastKeybindingsChanged }) => {
          if (!disposed && state.core.keybindings === keybindings) {
            broadcastKeybindingsChanged(next)
          }
        })
        .catch(() => {})
    }
  }
  options.registerFirstSettingsSnapshot?.(hydrateKeybindings)
  const unsubscribeNativeSettings = nativeSettings.onSettingsChanged((updates, settings) => {
    if ('automaticUpdateMode' in updates || 'automaticUpdates' in updates) {
      applyAutomaticUpdatesSetting()
    }
    const modeChanged =
      'computerAwakeMode' in updates || 'keepComputerAwakeWhileAgentsRun' in updates
    if ('keepScreenOn' in updates || modeChanged) {
      agentAwakeService.applySettings({
        ...('keepScreenOn' in updates ? { keepScreenOn: settings.keepScreenOn === true } : {}),
        ...(modeChanged ? { mode: computerAwakeModeOf(settings) } : {})
      })
    }
  })

  registerLazyOauthLoopbackHandlers()
  registerLazyGoogleSetupHandlers()
  registerLazyTerminalRenderDesyncEvidenceHandlers()
  registerLazyFeedbackHandlers()
  registerLazyExportHandlers()
  registerLazyPetHandlers()
  registerLazySettingsImportAndAppIconHandlers(nativeSettings)
  registerFloatingWorkspacePickers(coreCalls.trustFloatingDirectory)
  setBunAotRuntimePrestageHandler((version) =>
    coreCalls.prestageBunAotRuntime(version).catch(() => {})
  )
  setCoreDiagnosticsReader(coreCalls.flushDiagnostics)
  registerLazyDiagnosticsHandlers()
  registerLazyComputerUsePermissionHandlers()
  registerLazyCliHandlers()
  registerLazyDashboardHandlers(nativeSettings, () => keybindings)
  registerLazyDeveloperPermissionHandlers()
  const registeredWslStubs = process.platform !== 'win32'
  if (registeredWslStubs) {
    registerNonWindowsWslIpcStubs()
  }
  ipcMain.handle('orcaProfiles:list', () => readOrcaProfileListResult(options.profileUserDataPath))
  const disposeNativeUI = registerNativeUIHandlers()
  const disposeDictationScreenAwake = registerDictationScreenAwakeHandler()
  ipcMain.handle('settings:listFonts', async () =>
    (await import('../window/desktop-integration/system-fonts')).listSystemFontFamilies()
  )
  registerLazyIpcHandleGroup(['runtimeEnvironments:browserClientHostViewer'], async (ipc) => {
    const { pairedRuntimeBrowserClientHostViewer } =
      await import('../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-viewers')
    ipc.handle('runtimeEnvironments:browserClientHostViewer', (_event, id: unknown) =>
      typeof id === 'string' ? pairedRuntimeBrowserClientHostViewer(id) : null
    )
  })
  registerLazyIpcHandleGroup(NATIVE_MEMORY_IPC_CHANNELS, async (ipc) => {
    const [{ isResourceWindowVisible }, { countHiddenBrowserPages }] = await Promise.all([
      import('../window/visibility/resource-view-admission'),
      import('../perf-notices/hidden-browser-pages')
    ])
    ipc.handle('memory:resourceWindowVisible', (event) =>
      isResourceWindowVisible(BrowserWindow.fromWebContents(event.sender))
    )
    ipc.handle('memory:countHiddenBrowserPages', (_event, hiddenForMs: unknown) =>
      countHiddenBrowserPages(typeof hiddenForMs === 'number' ? hiddenForMs : 0)
    )
  })
  const downloadContext = createDownloadSessionContext()
  registerLazyFilesystemSecondaryHandlers(downloadContext)
  registerLazyNativeChatFrameCaptureHandler()
  registerLazySpeechMediaPauseHandlers()
  const disposeDesktopActions = registerBackendDesktopActions(state.backend, nativeSettings)
  ipcMain.handle('app:restart', async (event) => {
    if (!isFullTrustRendererSender(event.sender)) {
      throw new Error('Unauthorized app:restart sender')
    }
    if (routeAppRestartRequest(event.sender) === 'handed-to-main-window') {
      return
    }
    await restartApp('renderer-request')
  })
  if (process.platform === 'win32') {
    ipcMain.handle('app:restartAsAdministrator', async (event) => {
      if (!isFullTrustRendererSender(event.sender)) {
        throw new Error('Unauthorized app:restartAsAdministrator sender')
      }
      const { prepareBackendAdministratorRestart } =
        await import('./quit/windows-administrator-restart')
      await restartApp('windows-administrator', await prepareBackendAdministratorRestart())
    })
  }
  ipcMain.handle('app:relaunch', async (event) => {
    if (!isFullTrustRendererSender(event.sender)) {
      throw new Error('Unauthorized app:relaunch sender')
    }
    // Use normal quit so will-quit flushes pending UI writes and waits for the old backend to exit.
    await restartApp('renderer-request')
  })
  const disposeNativeApp = registerNativeAppHandlers(nativeSettings, {
    onQuit: options.onQuit,
    onBeforeRelaunch: options.onBeforeRelaunch
  })

  return () => {
    if (disposed) {
      return
    }
    disposed = true
    clearTimeout(shortcutRetry)
    unsubscribePluginShortcuts?.()
    unsubscribeNativeSettings()
    unsubscribeFloatingKeybindingSync?.()
    unsubscribeKeepAwakePolicy()
    unsubscribeAgentAwakeChanged()
    unsubscribeBrowserKeybindings()
    agentAwakeService.dispose()
    disposeDictationScreenAwake()
    if (state.agentAwakeService === agentAwakeService) {
      state.agentAwakeService = null
    }
    if (state.core.keybindings === keybindings) {
      state.core.keybindings = null
    }
    setBunAotRuntimePrestageHandler(null)
    setCoreDiagnosticsReader(null)
    disposeDesktopActions()
    disposeNativeApp()
    disposeNativeUI()
    for (const transferId of Array.from(downloadContext.downloadSessions.keys())) {
      void downloadContext.closeDownloadSession(transferId, true)
    }
    removeHandlers([
      ...DIRECT_NATIVE_CHANNELS,
      ...SETTINGS_IMPORT_CHANNELS,
      ...CUSTOM_APP_ICON_CHANNELS,
      ...FILESYSTEM_DOWNLOAD_CHANNELS,
      ...BROWSER_HUB_IPC_CHANNELS,
      'browser:session:clientRouteImportSources',
      ...KEYBINDINGS_IPC_CHANNELS,
      ...CRASH_REPORTING_IPC_CHANNELS,
      ...UPDATER_IPC_CHANNELS,
      ...CLI_IPC_CHANNELS,
      ...DASHBOARD_POPOUT_IPC_CHANNELS,
      'nativeChat:captureFrame',
      ...SPEECH_MEDIA_PAUSE_IPC_CHANNELS,
      ...DEVELOPER_PERMISSION_CHANNELS,
      ...(registeredWslStubs ? NON_WINDOWS_ALL_CHANNELS : [])
    ])
    ipcMain.removeAllListeners?.('crashReports:recordBreadcrumb')
  }
}
