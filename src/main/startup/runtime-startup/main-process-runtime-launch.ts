import { findBundledWebClientRoot } from '../../../shared/web-client/bundled-web-client-root'
import {
  getCanonicalUserDataPath,
  migrateMobilePairingDataToCanonicalUserDataPath
} from '../../persistence/loading-store/user-data-path'
import { app, type BrowserWindow } from 'electron'
import type { DesktopRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc-desktop'
import { installRuntimeRpc } from './install-runtime-rpc'
import type { MainWindowOpenOptions } from '../../window/main-window/main-window-contracts'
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
import { mainProcessState as state } from '../main-process-state'
import { abortMainProcessQuit } from '../quit/main-process-quit'
import { appWindowList } from '../../window/window-list/app-window-list-coordinator'
import { installDesktopWindowOwnershipAdapter } from '../../window/ownership/desktop-window-ownership-adapter'
import { logStartupMilestone } from '../diagnostics/startup-diagnostics'
import { scheduleAgentLaunchRecordWarmup } from '../agent-accounts/agent-launch-record-warmup'
import { beginChatJournalStartup, chatJournalHostServing } from './chat-journal-startup'

export type MainProcessRuntimeLaunchOptions = {
  openMainWindow: (options?: MainWindowOpenOptions) => BrowserWindow | Promise<BrowserWindow>
  handleMacAppActivation: () => void
}

function prepareRuntimeRpcPaths() {
  // Migrate pairing credentials from late-resolved userData before switching to the canonical path.
  migrateMobilePairingDataToCanonicalUserDataPath(app.getPath('userData'))
  return {
    userDataPath: getCanonicalUserDataPath(),
    webClientRoot: findBundledWebClientRoot(app.getAppPath())
  }
}

async function launchDesktopMode(
  runtimeRpc: DesktopRuntimeRpcServer,
  shellPathReady: Promise<void>,
  desktopWindow: BrowserWindow | null,
  openMainWindow: MainProcessRuntimeLaunchOptions['openMainWindow']
): Promise<void> {
  // Retain startup failure on incomplete runtime composition.
  if (!runtimeRpc) {
    throw new Error('runtime_rpc_unavailable')
  }
  // Register before proxy await so concurrent token mints wait rather than fail provider_missing; installer requests are already guarded.
  runtimeRpc.whenPairingReady(startMainProcessRelayService)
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
  connectMainProcessConnectorCloud()
  // Create the window before awaiting proxy readiness; the request guard already fences fetches.
  await state.initialProxyApplicationReady
  // Apply persisted proxy before the push gateway's first request.
  runtimeRpc.whenPairingReady(startDesktopPushService)
  // Request macOS notification permission after reveal or the maximized window can hide it.
  win.once('show', () => {
    // Await i18n so the one-time prompt is not stuck in the English fallback.
    void state.mainProcessI18nReady.then(() => {
      // Initialization failure can leave no Store; do not throw inside Electron listeners.
      const store = state.store
      // Wizard finishers already set notificationPermissionRequested; skippers register once onboarding settles.
      if (
        store &&
        store.getOnboarding().closedAt !== null &&
        store.getOnboardingProgress().onboardingSettled !== false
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
      console.error(error instanceof Error ? error.message : String(error))
      app.exit(1)
      return
    }
  }
  state.serveOptions = serveOptions
  installCloudSessionShutdownFlush()
  const runtimeRpc = installRuntimeRpc(runtime, serveOptions, prepareRuntimeRpcPaths())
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
  if (!serveOptions && state.activeOrcaProfile) {
    installDesktopWindowOwnershipAdapter({
      runtime,
      nativeSettings: state.nativeSettings,
      isQuitting: () => state.isQuitting,
      onQuitAborted: abortMainProcessQuit,
      getKeybindings: () => state.core.keybindings?.getOverrides()
    })
    // Subscribe synchronously and start the async read off the primary window's critical path.
    const windowListReady = appWindowList.initialize(state.activeOrcaProfile.profileDirectory)
    void runtime.windowOwnership.beginRestore(windowListReady)
  }
  let desktopWindow: BrowserWindow | null = null
  if (process.platform === 'win32' && app.isPackaged && !serveOptions) {
    const { startWindowsDesktopBeforeShellPathReady } =
      await import('../shell-environment/windows-desktop-shell-path-startup')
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
