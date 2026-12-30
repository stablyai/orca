import { app, clipboard, dialog, ipcMain } from 'electron'
import { isRoutedOrcaDeepLink } from './startup/open-routing/orca-deep-link-url'
import { createMacAppActivationHandler } from './window/activation/macos-app-activation'
import {
  isBackgroundLaunch,
  isOrcadSidecarLaunch
} from './window/activation/foreground-activation-policy'
import {
  takeOpenForDesktopApp,
  type MacOpenOrigin
} from './startup/serve-launch/macos-desktop-open'
import {
  focusExistingWindow as focusExistingWindowAction,
  setMainWindowOpener
} from './startup/main-window/main-window-actions'
import { openMainWindow } from './startup/main-window/lazy-open-main-window'
import {
  checkMacWindowReopen,
  isWindowlessBundleRestarting
} from './startup/quit/mac-window-reopen'
import { mainProcessState as state } from './startup/main-process-state'
import { mainWindow } from './window/app-window-registry'
import { sendToMainWindow } from './window/app-window-routing'
import { runMainProcessPreflight } from './startup/main-process-preflight'
import { runWslHolderUninstallPreflight } from './startup/uninstall/wsl-holder-uninstall-preflight'
import { runAgentHooksUninstallPreflight } from './startup/uninstall/agent-hooks-uninstall-preflight'
import {
  runMainCompileCacheGenerationPreflight,
  scheduleMacMainCompileCachePrune
} from './startup/main-compile-cache'
import { runAfterFirstWindowShown } from './startup/main-window/first-window-deferral'
import { scheduleCompileCacheRelease } from './startup/compile-cache-release'
import { enableLinearRegexpFallback } from './startup/chromium-policy/linear-regexp-fallback'
import { ensureWindowsRendererRuntimeFiles } from './startup/windows-startup/windows-renderer-runtime-files'
import { registerMainProcessIpcHandlers } from './startup/main-process-ipc-bootstrap'
import { initializeMainProcessReady } from './startup/main-process-ready'
import { installMainProcessQuitHandlers } from './startup/quit/main-process-quit'
import {
  shouldActivateDesktopForSecondInstance,
  type SecondInstanceLaunchKind
} from './startup/profile-startup/single-instance-lock'
import type { DeepLink } from './startup/deep-link-state'
import { resolveOsOpenedDocuments } from './startup/open-routing/os-opened-documents'
import {
  formatProfileStateStartupFailure,
  isDivergedProfileStateFailure,
  profileStateStartupFailureClass
} from './persistence/profile-state/startup/profile-state-startup-failure'
import { recordDurableCrashBreadcrumb } from './crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import {
  chooseProfileStateCopy,
  chooseProfileStateRepair,
  presentProfileStateStartupRecoveryDialog,
  readProfileStateCopySavedTimes
} from './persistence/profile-state/startup/profile-state-startup-recovery-dialog'
import { profileStateDesktopRecoveryArgs } from './startup/profile-startup/profile-state-recovery-preflight'
import { relaunchWithoutNoNewPrivs } from './startup/quit/relaunch-without-no-new-privs'
import { profileStateRepairSectionApproval } from '../shared/orca-profiles/profile-state-recovery-command'
import { prepareEarlyMainUiLanguage, translateMain } from './i18n/main-i18n'
import { ProfileStateRecoveryRequiredError } from './persistence/profile-state/recovery/profile-state-recovery-required'
import { getProfileUserDataPath } from './orca-profiles/profile-storage-paths'
import { leaseAppImageGenerationForCurrentProcess } from './cli/appimage/appimage-generation-lease'
import { configureWslHostsGateForApp } from './wsl/host-lifecycle/wsl-host-gate-startup'
import { configureRemoteRuntimeE2EEV2HostLatch } from '../shared/remote-runtime/e2ee/node/remote-runtime-e2ee-v2-host-latch'
import { ignoreInheritedWslHostsGateState } from '../shared/remote-runtime/wsl-hosts/wsl-host-internal-gate'
import { registerOrcaProtocolClient } from './startup/open-routing/orca-protocol-registration'
import {
  portableBackends,
  portableBackendVersion,
  waitForPortableBackendsAtStartup
} from './updater/windows-portable/portable-backends'
import { portableRoot } from './portable/portable-package'
import { applyPortableAgentPaths } from './startup/configure-process'
import { win32 } from 'node:path'
import { clearWindowsStdHandleInheritance } from './startup/windows-startup/windows-std-handle-inheritance'
import { holdWindowsParentProcess } from './windows/windows-host-job'
import { installWindowsIsolatedSpawner } from './startup/windows-startup/windows-isolated-spawner'
import { removeWin32OpenSshPosixFdStateEnv } from '../shared/shell/launch/win32-openssh-posix-fd-state-env'
import { dropE2eSpawnLogOutsideE2e } from './startup/testing/e2e-spawn-log-env'
import {
  argvRequestsBackgroundOpen,
  BACKGROUND_OPEN_ARG
} from '../shared/app-lifecycle/launch/background-open-argv'
import { errorMessage } from '../shared/errors/error-message'
import {
  consumePendingOpenMobilePairing,
  dispatchMobilePairingUiOpen,
  setBackgroundWindowOpener,
  setMobilePairingUiOpener
} from './window/activation/background-window-open'
import { installFatalSignalListenerGuard } from './crash-reporting/fatal-signal-listener-guard'
import { installStdioWriteErrorSink } from './crash-reporting/stdio-write-error-sink'
import { installWorkerThreadDiagnostics } from './worker-threads/worker-thread-diagnostics'
import { installNativeSha256Digest } from './startup/native-sha256'
import { installAppImageMountExit } from './startup/quit/appimage-mount-exit'
import { ELECTRON_EMITTER_MAX_LISTENERS_PER_EVENT } from './window/electron-emitter-listener-budget'

// Before anything spawns, so no daemon, PTY or agent inherits it outside e2e.
dropE2eSpawnLogOutsideE2e()
// `orca serve` over Windows SSH inherits sshd's fd state, which hangs Git's ssh.exe.
removeWin32OpenSshPosixFdStateEnv(process.env)
// A fatal OOM must crash with a report, never spin on its own trap.
installFatalSignalListenerGuard()
// A dead terminal or full log volume must not turn a console line into a modal crash dialog.
installStdioWriteErrorSink()
installWorkerThreadDiagnostics()
installNativeSha256Digest()
// Each subsystem registers its own will-quit cleanup, more than Node's default cap of 10.
app.setMaxListeners(ELECTRON_EMITTER_MAX_LISTENERS_PER_EVENT)
if (process.platform === 'linux') {
  // Register the exit hook synchronously before preflight can call app.exit(1); /proc discovery runs async.
  void installAppImageMountExit()
}

ipcMain.handle('desktop:portableBackends', () => portableBackends)
ipcMain.handle('desktop:portableBackendVersion', (_event, index: number) =>
  portableBackendVersion(index)
)

setMainWindowOpener(openMainWindow)
setBackgroundWindowOpener(() => requestDesktopActivation([BACKGROUND_OPEN_ARG]))
ipcMain.handle('ui:consumePendingOpenMobilePairing', (e) =>
  consumePendingOpenMobilePairing(e.sender.id)
)
setMobilePairingUiOpener((envId) =>
  dispatchMobilePairingUiOpen(mainWindow(), envId, focusExistingWindowAction)
)

function publishDeepLink(link: DeepLink): void {
  if (link.kind === 'skill-share') {
    sendToMainWindow('ui:openSkillShare', link.shareId)
  } else {
    // Only a doorbell: the renderer pulls the link, so it is delivered exactly once.
    sendToMainWindow('ui:botLinkPending')
  }
}

function requestDesktopActivation(
  argv: readonly string[] = [],
  origin?: MacOpenOrigin,
  launchKind?: SecondInstanceLaunchKind
): void {
  if (isWindowlessBundleRestarting()) {
    return
  }
  state.deepLinks.capture(argv, publishDeepLink)
  state.pluginInstallLinks.capture(argv, (link) => {
    sendToMainWindow('ui:openPluginInstallLink', link)
  })
  state.osOpenedDocuments.capture(argv, publishOsOpenedDocuments)
  // Only an explicit `orca open` may show a tray-closed window from an automated launch.
  if (launchKind === 'background' && !argvRequestsBackgroundOpen(argv)) {
    return
  }
  // Duplicate serve launches must not activate a desktop on a headless server (#11935).
  if (!shouldActivateDesktopForSecondInstance(argv)) {
    return
  }
  if (takeOpenForDesktopApp(origin)) {
    return
  }
  const plainReopen =
    origin === 'activate' || (!origin && argv.length === 1 && argv[0] === process.execPath)
  if (plainReopen && checkMacWindowReopen(launchKind === 'user')) {
    return
  }
  const background = argvRequestsBackgroundOpen(argv)
  state.desktopActivationGate?.requestActivation({
    background,
    userLaunch: launchKind === 'user' && !background
  })
}

/** Buffer documents until listener readiness; webContents.send silently drops unhandled messages. */
function publishOsOpenedDocuments(): void {
  const targetWindow = mainWindow()
  if (!state.osDocumentOpenListenerReady || !targetWindow) {
    return
  }
  // Consume before awaiting to prevent duplicate renderer pulls; restore if delivery fails.
  const filePaths = state.osOpenedDocuments.consume()
  if (filePaths.length === 0) {
    return
  }
  void resolveOsOpenedDocuments(filePaths)
    .then((documents) => {
      if (targetWindow.isDestroyed() || targetWindow.webContents.isDestroyed()) {
        state.osOpenedDocuments.restore(filePaths)
        return
      }
      if (documents.length > 0) {
        targetWindow.webContents.send('ui:openMarkdownFiles', documents)
      }
    })
    .catch((error) => {
      state.osOpenedDocuments.restore(filePaths)
      console.warn('[os-open] Failed to resolve OS-opened documents:', error)
    })
}

const handleMacAppActivation = createMacAppActivationHandler({
  getWindow: () => mainWindow(),
  requestActivation: () => requestDesktopActivation([], 'activate')
})

// Early, while the process that launched Orca may still run.
holdWindowsParentProcess()
// Before anything spawns: no child may inherit Orca's std handles.
clearWindowsStdHandleInheritance()
installWindowsIsolatedSpawner()
// A relaunch or installer inherits the parent's published WSL gate state; this process recomputes.
ignoreInheritedWslHostsGateState()
// Build-time cache generation and uninstaller cleanups run instead of the app, never alongside it.
const preflightReady =
  !runMainCompileCacheGenerationPreflight(__dirname) &&
  !runWslHolderUninstallPreflight() &&
  !runAgentHooksUninstallPreflight() &&
  runMainProcessPreflight({
    focusExistingWindow: focusExistingWindowAction,
    requestDesktopActivation: (argv, launchKind) =>
      requestDesktopActivation(argv, undefined, launchKind)
  }) &&
  ensureWindowsRendererRuntimeFiles(state.isServeMode)

// Skip userData writes after losing the single-instance lock.
if (preflightReady) {
  enableLinearRegexpFallback()
  scheduleMacMainCompileCachePrune()
  scheduleCompileCacheRelease({
    afterStartup: (schedule) => runAfterFirstWindowShown(schedule, 30_000)
  })
  void leaseAppImageGenerationForCurrentProcess()
  // Worker-row writers and exit proofs read the boot id synchronously; read it before they run.
  void import('./system/system-boot').then(({ readSystemBootId }) => readSystemBootId())
  // Before any gate check: saved WSL work keeps a closed gate serving it.
  const wslHostsGateReady = configureWslHostsGateForApp(app)
  configureRemoteRuntimeE2EEV2HostLatch(app.getPath('userData'))
  // A launch restore is passive: it never boots a WSL host's distro, so drop the old wake list.
  if (process.platform === 'win32') {
    void import('./wsl/host-lifecycle/wsl-host-early-wake').then(
      ({ deleteLegacyWslHostWakeList }) => deleteLegacyWslHostWakeList(app.getPath('userData'))
    )
    // Sync WSL readers wait on this verdict instead of spawning wsl.exe; answer it early.
    void import('./wsl/discovery/wsl-installation').then(({ readWslInstallation }) =>
      readWslInstallation()
    )
  }
  app.on('open-url', (event, url) => {
    if (isWindowlessBundleRestarting()) {
      return
    }
    if (!state.deepLinks.accepts(url) && !isRoutedOrcaDeepLink(url)) {
      return
    }
    event.preventDefault()
    requestDesktopActivation([url], 'open')
  })
  // macOS can deliver Open With before ready; claim only supported paths.
  app.on('open-file', (event, filePath) => {
    if (isWindowlessBundleRestarting()) {
      return
    }
    if (!state.osOpenedDocuments.captureFilePaths([filePath], publishOsOpenedDocuments)) {
      return
    }
    event.preventDefault()
    // Cold-start activation must wait for Electron readiness; servers have no pending window.
    if (app.isReady() || state.isServeMode || isOrcadSidecarLaunch()) {
      requestDesktopActivation([], 'open')
    }
  })
  registerOrcaProtocolClient(app, {
    platform: process.platform,
    // A portable copy must not take orca:// links away from an installed Orca.
    desktopLaunch:
      !portableRoot && !state.isServeMode && !isBackgroundLaunch() && !isOrcadSidecarLaunch()
  })
  state.deepLinks.capture(process.argv)
  state.pluginInstallLinks.capture(process.argv)
  // The first renderer pulls on mount; nothing listens this early.
  state.osOpenedDocuments.capture(process.argv)
  registerMainProcessIpcHandlers()
  installMainProcessQuitHandlers()
  void app.whenReady().then(async () => {
    try {
      if (portableBackends) {
        const inventory = await waitForPortableBackendsAtStartup()
        if (inventory) {
          applyPortableAgentPaths([...new Set(inventory.files.map((file) => win32.dirname(file)))])
        } else {
          console.warn(
            '[portable] Portable backend discovery exceeded startup timeout; continuing without portable backend PATH entries.'
          )
        }
      }
      await wslHostsGateReady
      await initializeMainProcessReady({
        openMainWindow,
        handleMacAppActivation
      })
    } catch (error) {
      const detail = errorMessage(error)
      const message =
        formatProfileStateStartupFailure(error) ?? `Orca could not finish starting: ${detail}`
      const failureClass = profileStateStartupFailureClass(error)
      if (failureClass !== undefined) {
        recordDurableCrashBreadcrumb(
          'profile_state_startup_failed',
          { failure_class: failureClass },
          undefined,
          undefined,
          'sync'
        )
      }
      console.error(`[profile-state] ${message}`)
      if (!state.isServeMode && !isBackgroundLaunch()) {
        try {
          await prepareEarlyMainUiLanguage()
          const userDataPath = getProfileUserDataPath()
          if (isDivergedProfileStateFailure(error)) {
            const choice = await chooseProfileStateCopy({
              ...readProfileStateCopySavedTimes(userDataPath),
              showMessageBox: (options) => dialog.showMessageBox(options),
              translate: translateMain
            })
            if (choice !== undefined) {
              // Recovery needs both profile locks, which only a fresh process can own safely.
              relaunchWithoutNoNewPrivs({
                args: profileStateDesktopRecoveryArgs(process.argv, {
                  userDataPath,
                  selector: { kind: choice }
                })
              })
            }
            app.exit(1)
            return
          }
          if (
            error instanceof ProfileStateRecoveryRequiredError &&
            error.repairableSections !== undefined
          ) {
            const sections = error.repairableSections
            if (
              await chooseProfileStateRepair({
                sections,
                showMessageBox: (options) => dialog.showMessageBox(options),
                translate: translateMain
              })
            ) {
              relaunchWithoutNoNewPrivs({
                args: profileStateDesktopRecoveryArgs(process.argv, {
                  userDataPath,
                  profileId: error.profileId,
                  selector: {
                    kind: 'repair',
                    sections: sections.map(profileStateRepairSectionApproval)
                  }
                })
              })
            }
            app.exit(1)
            return
          }
          await presentProfileStateStartupRecoveryDialog({
            message:
              formatProfileStateStartupFailure(error, translateMain) ??
              translateMain(
                'startupFailure.finishFailed',
                'Orca could not finish starting: {{detail}}',
                { detail }
              ),
            ...(failureClass === 'recovery-required' || failureClass === 'ambiguous-authority'
              ? { recoveryCommand: 'orca profile state exports' }
              : {}),
            showMessageBox: (options) => dialog.showMessageBox(options),
            copyToClipboard: (text) => clipboard.writeText(text),
            translate: translateMain
          })
        } catch (dialogError) {
          console.warn('[profile-state] Recovery dialog failed; exiting safely:', dialogError)
        }
      }
      app.exit(1)
    }
  })
}
