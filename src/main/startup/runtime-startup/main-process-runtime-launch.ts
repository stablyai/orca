import { app, type BrowserWindow } from 'electron'
import { findBundledWebClientRoot } from '../../../shared/web-client/bundled-web-client-root'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  getCanonicalUserDataPath,
  migrateMobilePairingDataToCanonicalUserDataPath
} from '../../persistence/loading-store/user-data-path'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { resolveServePinnedBindHost } from '../serve-launch/serve-pinned-bind-host'
import { isOrcadSidecarLaunch } from '../../window/activation/foreground-activation-policy'
import type { MainWindowOpenOptions } from '../../window/main-window/main-window-contracts'
import { registerLazyMobileHandlers } from '../../ipc/register-lazy-mobile-handlers'
import { prepareRuntimeEnvironmentBrowserPlacement } from '../../runtime/environments/browser-hosting/runtime-environment-browser-placement'
import { getRuntimeEnvironmentRegistryRoot } from '../../runtime/environments/catalog/runtime-environment-registry-root'
import { createRuntimeEnvironmentMobileRelayHosts } from '../../runtime/environments/mobile-relay/runtime-environment-mobile-relay-hosts'
import { getDesktopRelayStatus } from '../cloud-startup/main-process-relay-status'
import { startMainProcessRelayService } from '../cloud-startup/main-process-relay-startup'
import type { ServeOptions } from '../serve-launch/serve-options'
import {
  bindTerminalRuntimeStartupServices,
  startTerminalRuntimeStartupServices
} from '../pty-startup/main-process-pty-startup'
import { installCloudSessionShutdownFlush } from '../cloud-startup/cloud-session-shutdown-flush'
import { triggerStartupNotificationRegistration } from '../../ipc/notifications/startup-notification-registration'
import { startDesktopPushService } from '../cloud-startup/main-process-push-startup'
import {
  connectMainProcessConnectorCloud,
  installMainProcessConnectorCloud
} from '../cloud-startup/main-process-connector-startup'
import { beginSavedWindowRestore } from '../saved-window-restore'
import { mainProcessState as state } from '../main-process-state'
import { mainWindowWebContents } from '../../window/app-window-registry'
import { sendToAllFullWindows, sendToMainWindow } from '../../window/app-window-routing'
import { appWindowList } from '../../window/window-list/app-window-list-coordinator'
import {
  installProcessWindowOwnershipAdapter,
  installWindowOwnershipOnFirstServeWindow
} from './serve-window-ownership'
import { logStartupMilestone } from '../../diagnostics/startup-diagnostics'
import { scheduleAgentLaunchRecordWarmup } from '../agent-accounts/agent-launch-record-warmup'
import { beginChatJournalStartup, chatJournalHostServing } from './chat-journal-startup'

type RuntimeService = NonNullable<typeof state.core.runtime>

export type MainProcessRuntimeLaunchOptions = {
  openMainWindow: (options?: MainWindowOpenOptions) => BrowserWindow | Promise<BrowserWindow>
  handleMacAppActivation: () => void
}

/** Construct the runtime RPC server with serve-specific bind and port exposure settings. */
function installRuntimeRpc(
  runtime: RuntimeService,
  serveOptions: ServeOptions | null
): OrcaRuntimeRpcServer {
  // Migrate pairing credentials from late-resolved userData before switching to the canonical path.
  migrateMobilePairingDataToCanonicalUserDataPath(app.getPath('userData'))
  // Use OS-assigned ports for concurrent E2E Electron instances to avoid EADDRINUSE.
  const isE2E = Boolean(process.env.ORCA_E2E_USER_DATA_DIR)
  const requestedE2EWsPort = process.env.ORCA_E2E_RUNTIME_WS_PORT
  const e2eWsPort = requestedE2EWsPort === undefined ? 0 : Number(requestedE2EWsPort)
  if (isE2E && (!Number.isInteger(e2eWsPort) || e2eWsPort < 0 || e2eWsPort > 65_535)) {
    throw new Error(`Invalid ORCA_E2E_RUNTIME_WS_PORT value: ${requestedE2EWsPort}`)
  }
  // STA-1511: separate dev port from packaged Orca so pairing/repro URLs do not fall back unpredictably.
  const devWsPort = !app.isPackaged && !isE2E ? 6769 : undefined
  const pinnedBindHost = resolveServePinnedBindHost({
    orcadSidecar: isOrcadSidecarLaunch(),
    serveOptions
  })
  const installRemoteHooks = state.core.installRemoteManagedAgentHooks
  const runtimeRpc = new OrcaRuntimeRpcServer({
    runtime,
    // Pairing must use pre-setName canonical userData or restarts can lose devices.
    userDataPath: getCanonicalUserDataPath(),
    enableWebSocket: true,
    // STA-2370: desktop stays loopback until pairing; serve explicitly opts into remote access and E2E needs harness-wide bind.
    exposeNetworkByDefault: Boolean(serveOptions) || isE2E,
    onRemoteRuntimeClientReady: installRemoteHooks && {
      notify: installRemoteHooks,
      // A default serve link is also used by local browsers. A configured address can front a tunnel.
      includeForwardedPairings: serveOptions === null || Boolean(serveOptions.pairingAddress)
    },
    ...(pinnedBindHost !== undefined ? { pinnedBindHost } : {}),
    ...(serveOptions
      ? {
          serveNetworkSources: {
            allowPublic: serveOptions.allowPublic,
            refusePublic: serveOptions.refusePublic,
            pairingAddress: serveOptions.pairingAddress
          }
        }
      : {}),
    ...(isE2E ? { wsPort: e2eWsPort } : {}),
    ...(devWsPort !== undefined ? { wsPort: devWsPort } : {}),
    ...(serveOptions?.wsPort !== undefined
      ? {
          wsPort: serveOptions.wsPort,
          // Explicit serve --port replaces stale fallback (#8535); defaults retain fallback-first pairing stability.
          preferPinnedWsPort: true,
          requirePinnedWsPort: true
        }
      : {}),
    webClientRoot: findBundledWebClientRoot(app.getAppPath())
  })
  state.core.runtimeRpc = runtimeRpc
  runtime.parts.tabs.setAgentSenderPeerKey(() => runtimeRpc.getE2EEPublicKey())
  runtimeRpc.setMobileDesktopRelayHosts(
    createRuntimeEnvironmentMobileRelayHosts(
      () => state.nativeSettings ?? state.store,
      (host, enabled) =>
        prepareRuntimeEnvironmentBrowserPlacement(getRuntimeEnvironmentRegistryRoot(), {
          selector: host.environmentId,
          expectedPairingRevision: host.pairingRevision,
          preference: 'auto',
          requireStatus: true,
          enabled
        })
    )
  )
  registerLazyMobileHandlers(runtimeRpc, {
    getRelayStatus: getDesktopRelayStatus,
    consumePendingUnpairedDeviceAuthFailure: (webContentsId) => {
      if (
        mainWindowWebContents()?.id !== webContentsId ||
        !state.core.pendingUnpairedDeviceAuthFailure
      ) {
        return false
      }
      state.core.pendingUnpairedDeviceAuthFailure = false
      return true
    },
    consumePendingPairingNotifications: (webContentsId) => {
      if (
        mainWindowWebContents()?.id !== webContentsId ||
        state.core.pendingDesktopPairingNotifications.length === 0
      ) {
        return []
      }
      return state.core.pendingDesktopPairingNotifications.splice(0)
    }
  })
  // Pairing and revocation complete in main with no renderer call, so push them to open lists.
  runtimeRpc.setOnPairedDevicesChanged(() => {
    sendToAllFullWindows('mobile:devicesChanged')
  })
  // Surface CLI-minted pairing offers and first-time device connections on desktop.
  if (!serveOptions) {
    runtimeRpc.setOnDesktopPairingNotification((notification) => {
      const queue = state.core.pendingDesktopPairingNotifications
      const existingIndex = queue.findIndex((item) => item.deviceId === notification.deviceId)
      if (existingIndex !== -1) {
        queue.splice(existingIndex, 1)
      }
      queue.push(notification)
      if (queue.length > 8) {
        queue.splice(0, queue.length - 8)
      }
      sendToMainWindow('mobile:pairingNotification')
    })
  }
  // Repeated direct-auth failures need a re-pairing explanation rather than silent nonconnection.
  runtimeRpc.setOnUnpairedDeviceAuthFailure(() => {
    // Retain the one-shot across the runtime-start/renderer-mount race.
    state.core.pendingUnpairedDeviceAuthFailure = true
    sendToMainWindow('mobile:unpairedDeviceAuthFailure')
  })
  return runtimeRpc
}

async function launchDesktopMode(
  runtimeRpc: OrcaRuntimeRpcServer,
  shellPathReady: Promise<void>,
  desktopWindow: BrowserWindow | null,
  openMainWindow: MainProcessRuntimeLaunchOptions['openMainWindow']
): Promise<void> {
  // Retain startup failure on incomplete runtime composition.
  if (!runtimeRpc) {
    throw new Error('runtime_rpc_unavailable')
  }
  // PTY spawn gates permit parallel window/RPC startup without racing daemon-provider adoption.
  const [win, runtimeRpcStartResult] = await Promise.all([
    Promise.resolve(desktopWindow ?? openMainWindow()),
    shellPathReady
      .then(() => runtimeRpc.start())
      .then(
        () => ({ ok: true as const }),
        async (error: unknown) => {
          const { recordRuntimeRpcStartFailure } =
            await import('../../runtime/rpc/server/runtime-rpc-startup-failure')
          recordRuntimeRpcStartFailure(error)
          return { ok: false as const, error }
        }
      )
  ])
  scheduleAgentLaunchRecordWarmup(win)
  // Restore filters and secondary openers were registered before launch; drop claims for any window that did not open.
  void appWindowList
    .restoreSecondaryWindowsAfterPrimary(win, {
      prepareRestore: () => state.core.runtime?.windowOwnership.claimsReady,
      onComplete: async () => {
        await state.core.runtime?.windowOwnership.finishRestore()
      }
    })
    .catch((error) => {
      console.warn('[window-list] Secondary window restore failed:', error)
      void state.core.runtime?.windowOwnership.finishRestore()
    })
  chatJournalHostServing()
  if (!runtimeRpcStartResult.ok) {
    // Await i18n only for the failure dialog; parallel launch must not show English fallback to non-English users.
    void state.mainProcessI18nReady.then(async () => {
      const { showRuntimeRpcStartupFailureDialog } =
        await import('../../host/electron-runtime-rpc-startup-failure-dialog')
      showRuntimeRpcStartupFailureDialog(win, runtimeRpcStartResult.error)
    })
  }
  // Register before proxy await so concurrent token mints wait rather than fail provider_missing; installer requests are already guarded.
  startMainProcessRelayService(runtimeRpc)
  connectMainProcessConnectorCloud()
  // Create the window before awaiting proxy readiness; the request guard already fences fetches.
  await state.initialProxyApplicationReady
  // Apply persisted proxy before the push gateway's first request.
  startDesktopPushService(runtimeRpc)
  // Request macOS notification permission after reveal or the maximized window can hide it.
  win.once('show', () => {
    // Await i18n so the one-time prompt is not stuck in the English fallback.
    void state.mainProcessI18nReady.then(() => {
      // Initialization failure can leave no Store; do not throw inside Electron listeners.
      const store = state.store
      // Wizard finishers already set notificationPermissionRequested; skippers register once onboarding settles.
      if (
        store &&
        store.parts.preferences.getOnboarding().closedAt !== null &&
        store.parts.preferences.getOnboardingProgress().onboardingSettled !== false
      ) {
        triggerStartupNotificationRegistration(store)
      }
    })
  })
}

export async function initializeMainProcessRuntimeLaunch(
  options: MainProcessRuntimeLaunchOptions
): Promise<void> {
  const runtime = state.core.runtime
  const shellPathHydration = state.windowsShellPathHydration
  if (!runtime || (process.platform === 'win32' && !shellPathHydration)) {
    throw new Error('Runtime and shell-path services must be initialized before launch')
  }
  let serveOptions: ServeOptions | null = null
  if (state.isServeMode) {
    try {
      const { getServeOptions } = await import('../serve-launch/serve-options')
      serveOptions = getServeOptions(process.argv)
    } catch (error) {
      console.error(errorMessage(error))
      app.exit(1)
      return
    }
  }
  state.serveOptions = serveOptions
  installCloudSessionShutdownFlush()
  const runtimeRpc = installRuntimeRpc(runtime, serveOptions)
  installMainProcessConnectorCloud(serveOptions !== null)
  const shellPathReady = shellPathHydration ? shellPathHydration.whenReady() : Promise.resolve()
  // Publish the same shell-PATH generation to renderer Git and terminal startup barriers.
  state.shellPathReady = shellPathReady
  // Repair known poisoned DACL before renderer initialization; the ordinary probe finishes too late to prevent its first crash.
  if (process.platform === 'win32' && !state.isServeMode && serveOptions === null) {
    const { repairKnownPoisonedInstallDirBeforeWindow } =
      await import('../windows-install-permissions/windows-install-dir-acl-recovery')
    const aclGate = await repairKnownPoisonedInstallDirBeforeWindow({
      isServeMode: false,
      userDataPath: app.getPath('userData'),
      appVersion: app.getVersion()
    })
    if (aclGate !== 'not-marked' && aclGate !== 'skipped') {
      logStartupMilestone('install-dir-acl-repair-blocking-done', { mode: aclGate })
    }
  }
  if (serveOptions) {
    installWindowOwnershipOnFirstServeWindow(runtime)
  } else if (state.activeOrcaProfile) {
    installProcessWindowOwnershipAdapter(runtime)
    // Subscribe synchronously and start the async read off the primary window's critical path.
    beginSavedWindowRestore(
      runtime,
      state.activeOrcaProfile.profileDirectory,
      app.getPath('userData')
    )
  }
  let desktopWindow: BrowserWindow | null = null
  if (process.platform === 'win32' && app.isPackaged && !serveOptions) {
    const { startWindowsDesktopBeforeShellPathReady } =
      await import('../../shell-environment/windows-desktop-shell-path-startup')
    const desktopStartup = startWindowsDesktopBeforeShellPathReady({
      bindServices: bindTerminalRuntimeStartupServices,
      openWindow: (onLoadSettled) =>
        options.openMainWindow({
          revealOnDidFinishLoad: true,
          // A failed load has nothing left to protect, so terminals should not wait out the fallback.
          loadObserver: { onLoaded: onLoadSettled, onError: onLoadSettled }
        }),
      shellPathReady,
      startServices: startTerminalRuntimeStartupServices
    })
    desktopWindow = await desktopStartup.window
  } else {
    // Start AppImage extraction before daemon host selection briefly awaits it; serve manages its own bounded extraction.
    if (!serveOptions && process.platform === 'linux') {
      void import('../../cli/appimage/appimage-copy-pre-extraction').then(
        ({ startAppImageCopyPreExtraction }) => startAppImageCopyPreExtraction()
      )
    }
    await shellPathReady
    bindTerminalRuntimeStartupServices(Promise.resolve(startTerminalRuntimeStartupServices()))
  }
  beginChatJournalStartup(runtime, serveOptions !== null)
  app.on('activate', options.handleMacAppActivation)
  if (serveOptions) {
    const { launchServeMode } = await import('./launch-serve-mode')
    await launchServeMode(runtime, runtimeRpc, serveOptions)
    return
  }
  await launchDesktopMode(runtimeRpc, shellPathReady, desktopWindow, options.openMainWindow)
}
