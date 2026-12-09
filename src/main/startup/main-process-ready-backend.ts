import { app, session, type BrowserWindow } from 'electron'
import {
  BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
  BACKEND_RUNTIME_CORE_IPC_JIRA_IMAGE_METHOD,
  BackendRuntimeCoreIpcJiraImageResultSchema,
  JiraImageGrantSnapshotSchema,
  type JiraImageGrantSnapshot
} from '../../shared/backend/backend-runtime-contract'
import { PR_REFRESH_BACKEND_READY } from '../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import { BackendSupervisor } from '../backend-desktop/backend-supervisor'
import { initializeBrowserClientHostId } from '../browser/client-hosts/lifecycle/browser-client-host-id'
import {
  browserCertificateTrustController,
  browserManager
} from '../browser/guest-lifecycle/manager/browser-manager'
import { handleBrowserGuestLogin } from '../browser/guest-lifecycle/prompts/browser-http-auth-prompt'
import { setBrowserNetworkProxySettingsResolver } from '../browser/sessions/proxy/browser-session-proxy'
import { browserSiteDisplayController } from '../browser/site-settings/display/browser-site-display-controller'
import { createDetachedNativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { installMainThreadHangWatchdog } from '../hang-watchdog/main-thread-hang-watchdog'
import { preservePreviousHangDetection } from '../hang-watchdog/previous-hang-detection'
import { registerLazyDocPreviewGrantHandlers } from '../ipc/register-lazy-doc-preview-grant-handlers'
import { createBackendCoreIpcForwarder } from '../ipc/runtime-client/backend-core-ipc-forwarding'
import { createBackendRuntimeForwarder } from '../ipc/runtime-client/backend-runtime-forwarding'
import { createBackendTerminalForwarder } from '../ipc/runtime-client/backend-terminal-forwarding'
import { sendToTrustedUIRenderer } from '../ipc/ui'
import { configureMacMenuDeadKeyGuard } from '../menu/macos-menu-dead-key'
import { handleElectronProxyLogin } from '../network/electron-proxy-credentials'
import { installElectronProxyRequestGuard } from '../network/electron-proxy-request-guard'
import { applyElectronProxySettings } from '../network/proxy-settings'
import { ensureActiveOrcaProfile } from '../orca-profiles/profile-index-store'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'
import * as activation from '../window/activation/foreground-activation-policy'
import { logStartupMilestone } from './diagnostics/startup-diagnostics'
import { updateGpuAccelerationAboutPanel } from './gpu-recovery/gpu-lifecycle'
import { mainProcessState as state } from './main-process-state'
import { initializeMainProcessI18nAndMenu } from './main-window/main-process-i18n-menu'
import { installPreviewProtocolHandlers } from './preview-protocol-handlers'
import type { MainProcessRuntimeLaunchOptions } from './runtime-startup/main-process-runtime-launch'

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
    handleBrowserGuestLogin(event, webContents, details, authInfo, callback)
  })
  const canonicalUserDataPath = getCanonicalUserDataPath()
  preservePreviousHangDetection(canonicalUserDataPath)
  installMainThreadHangWatchdog({ userDataPath: canonicalUserDataPath })
  app.on(
    'certificate-error',
    (event, webContents, url, error, certificate, callback, isMainFrame) =>
      browserCertificateTrustController.handleCertificateError({
        event,
        webContents,
        url,
        error,
        certificate,
        callback,
        isMainFrame
      })
  )
  const identity = state.devInstanceIdentity
  if (!identity) {
    throw new Error('Development identity is unavailable')
  }
  if (process.platform === 'win32') {
    app.setAppUserModelId(app.isPackaged ? identity.appUserModelId : process.execPath)
  }
  app.setName(identity.appName)
  if (process.platform === 'darwin') {
    app.dock?.setBadge('')
  }
  updateGpuAccelerationAboutPanel()
  const profile = ensureActiveOrcaProfile()
  state.activeOrcaProfile = profile
  initializeBrowserClientHostId(profile.profileDirectory)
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
  browserSiteDisplayController.followZoomSettings(nativeSettings)
  browserManager.setSiteDisplayController(browserSiteDisplayController)

  const MAX_JIRA_GRANT_SNAPSHOTS = 2048
  const jiraGrantSnapshots = new Map<string, JiraImageGrantSnapshot>()
  let handleRuntimeControl: ((method: string, params: unknown) => Promise<unknown>) | undefined
  const backend = new BackendSupervisor(null, {
    role: 'runtime',
    onRuntimeControl: (method, params) => {
      if (
        method === BACKEND_RUNTIME_CORE_IPC_HOST_METHOD &&
        typeof params === 'object' &&
        params !== null &&
        'op' in params &&
        params.op === 'jiraGrant' &&
        'grant' in params
      ) {
        const grant = JiraImageGrantSnapshotSchema.parse(params.grant)
        jiraGrantSnapshots.delete(grant.reference)
        jiraGrantSnapshots.set(grant.reference, grant)
        while (jiraGrantSnapshots.size > MAX_JIRA_GRANT_SNAPSHOTS) {
          const oldest = jiraGrantSnapshots.keys().next().value
          if (!oldest) {
            break
          }
          jiraGrantSnapshots.delete(oldest)
        }
        return Promise.resolve(null)
      }
      return handleRuntimeControl
        ? handleRuntimeControl(method, params)
        : Promise.reject(new Error('Runtime control handler is not registered.'))
    }
  })
  state.backend = backend
  installPreviewProtocolHandlers({
    readJiraAttachmentImage: async (reference, signal) => {
      const fallbackGrant = jiraGrantSnapshots.get(reference)
      const raw = await backend.callRuntimeControl(
        BACKEND_RUNTIME_CORE_IPC_JIRA_IMAGE_METHOD,
        fallbackGrant ? { reference, fallbackGrant } : { reference },
        signal
      )
      const parsed = BackendRuntimeCoreIpcJiraImageResultSchema.parse(raw)
      if (!parsed) {
        return null
      }
      const data =
        parsed.data.buffer instanceof ArrayBuffer
          ? new Uint8Array(parsed.data.buffer, parsed.data.byteOffset, parsed.data.byteLength)
          : new Uint8Array(parsed.data)
      return { data, mimeType: parsed.mimeType }
    }
  })
  const forwarder = createBackendRuntimeForwarder(backend)
  const coreIpcForwarder = createBackendCoreIpcForwarder(backend, {
    trackSender: (sender) => forwarder.trackSender(sender),
    getBackendIncarnation: () => backend.getConnectionState().incarnation,
    noteAiVaultScanProgress: (scanKey, active) => forwarder.noteAiVaultScanProgress(scanKey, active)
  })
  const terminalForwarder = createBackendTerminalForwarder(backend, {
    getMainWindow: () => state.mainWindow ?? undefined,
    trackSender: (sender) => forwarder.trackSender(sender)
  })
  handleRuntimeControl = forwarder.handleRuntimeControl
  forwarder.register()
  coreIpcForwarder.register()
  terminalForwarder.register()
  // macOS app activation skips DOM focus events, so emit the AI Vault refresh signal from main.
  const onAiVaultWindowFocus = (_event: unknown, window: BrowserWindow): void => {
    if (!window.isDestroyed()) {
      window.webContents.send('aiVault:windowFocused')
    }
  }
  const unsubscribeBackendState = backend.onConnectionStateChanged((next) => {
    if (!next.connected) {
      forwarder.clearActiveAiVaultScanProgress()
      forwarder.advancePRRefreshSequenceEpoch()
    } else if (next.incarnation) {
      sendToTrustedUIRenderer(PR_REFRESH_BACKEND_READY, next.incarnation)
    }
  })
  app.on('browser-window-focus', onAiVaultWindowFocus)
  app.once('will-quit', () => {
    jiraGrantSnapshots.clear()
    unsubscribeBackendState()
    app.off('browser-window-focus', onAiVaultWindowFocus)
    terminalForwarder.dispose()
    coreIpcForwarder.dispose()
    forwarder.dispose()
  })
  app.on('activate', options.handleMacAppActivation)
  if (process.platform === 'linux') {
    const { refuseRealtimeSchedulingUnderZeroRtTime } =
      await import('./linux-runtime/linux-realtime-scheduling-guard')
    await refuseRealtimeSchedulingUnderZeroRtTime()
  }

  const i18nAndMenuReady = initializeMainProcessI18nAndMenu()
  state.mainProcessI18nReady = i18nAndMenuReady.catch(() => {})
  const results = await Promise.allSettled([i18nAndMenuReady, options.openMainWindow()])
  for (const result of results) {
    if (result.status === 'rejected') {
      throw result.reason
    }
  }
}
