import { installElectronNativeServices } from '../host/electron-native-services'
import { captureBackendBootstrap } from '../backend-desktop/backend-supervisor'
import { app } from 'electron'
import os from 'node:os'
import { join } from 'node:path'
import { maybeRedirectCliLaunch } from './cli-launch/cli-launch-redirect'
import { runProfileStateRecoveryPreflight } from './profile-startup/profile-state-recovery-preflight'
import { argvRequestsServeMode, normalizeServeModeArgv } from './serve-launch/serve-mode-argv'
import {
  configureDevUserDataPath,
  configureElectronNetworkCompatibility,
  configureOrcaUserDataPathEnv,
  disableUnsupportedChromiumFeatures,
  enableMainProcessGpuFeatures,
  installDevParentDisconnectQuit,
  installDevParentSignalQuit,
  installDevParentWatchdog,
  patchPackagedProcessPath,
  optOutOfHiddenPageWakeUpThrottling
} from './configure-process'
import * as serveUpdateHandoff from '../updater/serve-update-handoff'
import {
  installUncaughtExceptionQuitGuard,
  installUnhandledRejectionLogging
} from './process-failure/main-process-error-guards'
import { configureRemoteServerUpdater } from '../runtime/hosts/management/remote-server-updater'
import { isQuittingForUpdate, loadUpdaterService } from '../updater/updater-service-slot'
import {
  getDevInstanceIdentity,
  shouldApplyPreReadyAppName
} from './profile-startup/dev-instance-identity'
import { configureLinuxDevShmUsage } from './linux-runtime/linux-dev-shm-policy'
import {
  isStartupDiagnosticsEnabled,
  logStartupDiagnostic
} from './diagnostics/startup-diagnostics'
import { startEventLoopDelayProbe } from '../diagnostics/event-loop-delay-probe'
import { readMainPowerContext } from '../power/read-main-power-context'
import {
  isMainThreadDiagnosticsEnabled,
  recordSubprocessSpawn,
  startMainThreadChurnProbe
} from '../diagnostics/main-thread-churn-probe'
import { setSpawnObserver } from '@orca/process-host/spawn-observer'
import { setDefaultProcessLauncher } from '@orca/process-host'
import { launchPlainProcessSpecOnPosixWorker } from '../git/command-runner/process-capture/process-spec-worker-launch'
import { settledDiffCache } from '../git/source-control/git-read-cache-invalidation'
import { reserveServeStdoutForReadiness } from '../server/serve-stdout-boundary'
import { createServeDesktopActivationGate } from './serve-launch/serve-desktop-activation'
import {
  shouldBypassSingleInstanceLock,
  shouldSkipSingleInstanceLock,
  acquireSingleInstanceLock,
  logSingleInstanceLockBypass,
  logSingleInstanceLockFailure
} from './profile-startup/single-instance-lock'
import { SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE } from '../../shared/app-lifecycle/launch/single-instance-exit-code'
import { configureAppProfileStartup } from '../app-profiles/app-profile-startup'
import { setAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { ElectronAppEnvironment } from '../host/electron-app-environment'
import { installMainProcessTreeKillGate } from '../pty/process-retirement/own-chromium-tree-kill-guard'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { ElectronSecretStore } from '../host/electron-secret-store'
import { selectLinuxKeyringBackend } from './linux-runtime/select-linux-keyring-backend'
import { initDataPath, getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'
import { applyMacPressAndHoldDefaultAtStartup } from '../window/desktop-integration/macos-press-and-hold-default'
import { configureSessionParseCachePersistence } from '../ai-vault/parse-cache/session-parse-cache-persistence'
import '../orca-profiles/profile-index-store'
// oxfmt-ignore
import { getProfileUserDataPath, initOrcaProfilePaths } from '../orca-profiles/profile-storage-paths'
import { recoverPendingProfileProjectMoves } from '../orca-profiles/project-transfer/profile-project-move-intent'
import { initStatsPath } from '../stats/collector'
import { registerDocPreviewSchemePrivileges } from '../browser/document-preview/doc-preview-protocol'
import { PRIVILEGED_CUSTOM_SCHEMES } from './chromium-policy/privileged-custom-schemes'
import { startCrashpadCapture } from '../crash-reporting/capture/crashpad-capture'
import { CrashReportStore } from '../crash-reporting/reports/crash-report-store'
import { recordCrashBreadcrumb } from '../crash-reporting/breadcrumbs/crash-breadcrumb-store'
import { getMainProcessLifecycleIdentity } from '../crash-reporting/process-exits/main-process-lifecycle-identity'
import {
  ensureVirtualDisplayForHeadlessServe,
  hasUsableLinuxDisplay,
  missingLinuxDisplayMessage
} from './linux-display/ensure-virtual-display'
import {
  createGpuCrashDiagnosticsRecorder,
  maybeApplyGpuFallbackForThisLaunch,
  registerGpuLifecycleHandlers
} from './gpu-recovery/gpu-lifecycle'
import { mainProcessState as state } from './main-process-state'
import { initializeSyntheticTitleRuntime } from './main-window/synthetic-title-runtime'
import { initializeBrowserProcessUserAgent } from '../browser/identity/browser-process-user-agent'
import { initializeBrowserIdentityModeStore } from '../browser/identity/mode/browser-identity-mode-store'
import { acquireProfileStateRuntimeAdmission } from '../persistence/profile-state/access/profile-state-access'
import { getActiveProfileStateLocation } from '../persistence/profile-state/offline-access/profile-state-active-location'
import {
  acquireDesktopProfileLockOrExplain,
  handleMainProcessPreflightFailure
} from './main-process-preflight-failure'
import { ensureWindowsAppDataPath } from './windows-startup/windows-app-data-path'
import { warnIfLayoutOwnerFlagMoved } from '../layout-owner/desktop-layout-owner-flag'

export type MainProcessPreflightOptions = {
  focusExistingWindow: (request: { background?: boolean }) => void
  requestDesktopActivation: (argv?: readonly string[]) => void
}

export function runMainProcessPreflight(options: MainProcessPreflightOptions): boolean {
  try {
    return (
      !serveUpdateHandoff.exitIfAppImagePostInstall() && initializeMainProcessPreflight(options)
    )
  } catch (error) {
    console.error('[startup] Preflight failed:', error)
    handleMainProcessPreflightFailure(error)
    return false
  }
}

function initializeMainProcessPreflight(options: MainProcessPreflightOptions): boolean {
  const isDev = !app.isPackaged
  // Resolve Windows appData before recovery/instance-lock steps can read userData.
  ensureWindowsAppDataPath(app)
  if (runProfileStateRecoveryPreflight()) {
    return false
  }
  // Redirect lost node-mode CLI launches before locking or argv rewriting; direct Linux serve exec preserves PID and only falls back on failure.
  const cliLaunchRedirect = maybeRedirectCliLaunch({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    execPath: process.execPath
  })
  if (cliLaunchRedirect.redirected) {
    app.exit(cliLaunchRedirect.status)
  }
  // #12677: extracted binaries can receive CLI-form serve argv without CLI normalization; preserve ordinary GUI argv identity.
  if (argvRequestsServeMode(process.argv)) {
    process.argv = normalizeServeModeArgv(process.argv)
  }
  state.isServeMode = process.argv.includes('--serve')
  // Reject missing display before Chromium teardown can segfault (#13719).
  if (app.isPackaged && !state.isServeMode && !hasUsableLinuxDisplay()) {
    process.stderr.write(`${missingLinuxDisplayMessage(false)}\n`)
    app.exit(1)
  }
  if (state.isServeMode) {
    reserveServeStdoutForReadiness()
  }
  state.desktopActivationGate = createServeDesktopActivationGate({
    // Hold activation until the startup window exists; early second-instance activation otherwise opens a duplicate and aborts launch.
    initialState: 'initializing',
    activateWindow: (request) => {
      // Updater replacement must not resurrect the old bundle.
      if (!isQuittingForUpdate()) {
        options.focusExistingWindow(request)
      }
    },
    onBlocked: (reason) => console.error(`[serve] Desktop activation blocked: ${reason}`)
  })
  installUncaughtExceptionQuitGuard()
  // #9441: log background rejections so restore failure cannot silently kill main.
  installUnhandledRejectionLogging()
  // Expose version without Electron imports for main/daemon TERM_PROGRAM_VERSION.
  process.env.ORCA_APP_VERSION = app.getVersion()
  configureRemoteServerUpdater(
    {
      getSnapshot: async (runtimeId) =>
        (await loadUpdaterService()).getRemoteServerUpdaterSnapshot(runtimeId),
      check: async (runtimeId, options) =>
        (await loadUpdaterService()).checkForRemoteServerUpdate(runtimeId, options),
      download: async (runtimeId) =>
        (await loadUpdaterService()).downloadRemoteServerUpdate(runtimeId),
      install: async (runtimeId, options) =>
        (await loadUpdaterService()).installRemoteServerUpdate(runtimeId, options)
    },
    state.isServeMode ? 'unsupported-headless-serve' : 'interactive'
  )
  patchPackagedProcessPath()
  // The synchronous seed covers early IPC; packaged login-shell hydration adds rc PATH later.
  if (app.isPackaged && process.platform !== 'win32') {
    void import('./shell-environment/hydrate-shell-path').then(
      async ({ hydrateShellPath, mergePathSegments }) => {
        const result = await hydrateShellPath()
        if (result.ok) {
          mergePathSegments(result.segments)
        } else {
          // Failed hydration keeps seeded fallbacks, which may differ from shell choice; log the reason for missing-CLI diagnosis.
          console.warn(
            `[shell-path] login-shell probe failed (${result.failureReason}); using seeded PATH`
          )
        }
      }
    )
  }
  // Register before spawning so CLI/relay-shared tree killing can reach main's gate and breadcrumbs.
  installMainProcessTreeKillGate()
  configureDevUserDataPath(isDev)
  // The identity needs the app profile, which is known only after its start.
  const identity = getDevInstanceIdentity(isDev, configureAppProfileStartup(isDev))
  state.devInstanceIdentity = identity
  state.devAgentHookEndpointNamespace = identity.isDev ? identity.appUserModelId : undefined
  configureOrcaUserDataPathEnv()
  // #16761: install the lazy environment accessor immediately after userData selection or early resolves can throw/memoize the wrong profile.
  setAppEnvironment(new ElectronAppEnvironment())
  // Capture after overrides, before ready-time app naming can change userData on case-sensitive filesystems.
  initDataPath()
  void warnIfLayoutOwnerFlagMoved(getCanonicalUserDataPath())
  startEventLoopDelayProbe('main', getCanonicalUserDataPath(), process.env, readMainPowerContext)
  if (process.platform === 'win32') {
    void Promise.all([
      import('../antigravity/hook-service'),
      import('../daemon/executable-host/windows/daemon-host-relocation')
    ]).then(([{ antigravityHookService }, { getRelocatedDaemonHost }]) => {
      antigravityHookService.setWindowsRuntimePathProvider(
        async () => (await getRelocatedDaemonHost())?.execPath ?? process.execPath
      )
    })
  }

  // Electron fixes the Keychain service name before ready; dev userData is already pinned so renaming cannot shift it.
  if (state.devInstanceIdentity && shouldApplyPreReadyAppName(state.devInstanceIdentity)) {
    app.setName(state.devInstanceIdentity.appName)
  }
  state.startupDiagnosticsEnabled = isStartupDiagnosticsEnabled()
  if (state.startupDiagnosticsEnabled) {
    logStartupDiagnostic('before-single-instance-lock', {
      version: app.getVersion(),
      packaged: app.isPackaged,
      platform: process.platform,
      osRelease: os.release(),
      userData: app.getPath('userData'),
      e2eUserData: Boolean(process.env.ORCA_E2E_USER_DATA_DIR)
    })
    void import('./diagnostics/event-loop-stall-probe').then(({ startEventLoopStallProbe }) =>
      startEventLoopStallProbe()
    )
  }
  // Session-long main-thread diagnostics (#7576) distinguish cold cache from unstable filesystem stamps via hit/miss/unprovable counts.
  if (isMainThreadDiagnosticsEnabled()) {
    // Include process-host spawns too; Git-only probe sites miss rg/ps/PTY helpers.
    setSpawnObserver(recordSubprocessSpawn)
  }
  // posix_spawn blocks its caller; under memory/disk pressure a launch on main froze the window for minutes.
  if (process.platform !== 'win32' && process.env.ORCA_CHILD_PROCESS_WORKER_DISABLED !== '1') {
    setDefaultProcessLauncher(launchPlainProcessSpecOnPosixWorker)
  }
  startMainThreadChurnProbe({ extraStats: () => ({ diffCache: settledDiffCache.stats() }) })
  // Lock after userData override so dev/packaged namespaces differ; concurrent dev copies also need separate profiles to avoid store corruption (#1326, #1312).
  const bypass = shouldBypassSingleInstanceLock({ isDev, isServeMode: state.isServeMode })
  const skip = shouldSkipSingleInstanceLock({ isDev, isServeMode: state.isServeMode })
  if (bypass) {
    // Allow diagnosis of false macOS lock loss before ordinary logs exist.
    logSingleInstanceLockBypass()
  }
  const hasLock = skip || bypass || acquireSingleInstanceLock(app, options.requestDesktopActivation)
  if (state.startupDiagnosticsEnabled) {
    logStartupDiagnostic('single-instance-lock-result', {
      acquired: hasLock,
      bypassed: bypass,
      skippedForE2E: skip
    })
  }
  if (!hasLock) {
    // A false lock loss otherwise resembles a silent crash; stderr remains available to packaged macOS and dev callers.
    logSingleInstanceLockFailure({
      isDevDesktop: isDev && !state.isServeMode,
      userDataPath: app.getPath('userData')
    })
    // Pre-ready graceful quit is deferred; exit now to avoid display-init SIGSEGV (#11935).
    app.exit(SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE)
    return false
  }
  // Electron's lock fences desktops; the shared profile lock also fences orcad serve.
  if (!skip && !bypass && !acquireDesktopProfileLockOrExplain(getCanonicalUserDataPath())) {
    return false
  }
  state.profileStateAdmission = acquireProfileStateRuntimeAdmission(getCanonicalUserDataPath())
  // Renderer and worker defaults must be fixed before any session exists.
  initializeBrowserProcessUserAgent(
    initializeBrowserIdentityModeStore(getCanonicalUserDataPath()).appliedMode
  )
  // Select Linux os_crypt before credential reads/config initialization; install lazy secret access before Store without triggering pre-ready Keychain resolution.
  selectLinuxKeyringBackend()
  setSecretStore(new ElectronSecretStore())
  installElectronNativeServices()
  // Couple only dev desktop lifetime; serve must outlive its CLI shim/background-shell parent.
  const shouldCoupleToDevParent = isDev && !state.isServeMode
  installDevParentDisconnectQuit(shouldCoupleToDevParent)
  installDevParentWatchdog(shouldCoupleToDevParent)
  installDevParentSignalQuit(shouldCoupleToDevParent)
  // #16761: install supervisor disconnect after canonical path setup but before any await, which would allow orphaning before listener installation.
  serveUpdateHandoff.installServeSupervisorDisconnectQuit(state.isServeMode)
  // Use captured userData for the next-launch press-and-hold record.
  applyMacPressAndHoldDefaultAtStartup(getCanonicalUserDataPath())
  // Late app.getPath may change across restarts; persistence needs canonical userData.
  configureSessionParseCachePersistence({
    filePath: join(getCanonicalUserDataPath(), 'ai-vault', 'session-parse-cache.json'),
    appVersion: app.getVersion()
  })
  initOrcaProfilePaths()
  // Recover cross-profile moves before Store opens either profile so no reader sees half-committed ownership.
  const profileUserDataPath = getProfileUserDataPath()
  recoverPendingProfileProjectMoves(
    profileUserDataPath,
    getActiveProfileStateLocation(profileUserDataPath)?.profileId
  )
  // Capture stats/usage paths before app naming can shift userData.
  initStatsPath()
  captureBackendBootstrap()
  // Register preview privileges before ready freezes the table or webviews lose fetch/secure-origin access.
  registerDocPreviewSchemePrivileges(PRIVILEGED_CUSTOM_SCHEMES)
  // Install Crashpad before first renderer; earlier CHECK failures have exit-code evidence only.
  startCrashpadCapture()
  state.crashReports = CrashReportStore.fromUserData()
  state.gpuCrashDiagnostics = createGpuCrashDiagnosticsRecorder()
  recordCrashBreadcrumb('app_started', {
    packaged: app.isPackaged,
    platform: process.platform,
    ...getMainProcessLifecycleIdentity()
  })
  disableUnsupportedChromiumFeatures()
  // Keep unconditional because GPU-fallback launches skip feature setup.
  optOutOfHiddenPageWakeUpThrottling()
  configureElectronNetworkCompatibility()
  configureLinuxDevShmUsage()
  maybeApplyGpuFallbackForThisLaunch()
  if (!state.gpuFallbackActiveThisLaunch) {
    enableMainProcessGpuFeatures()
  }
  // Linux offscreen browser capability requires a usable X display.
  state.headlessBrowserDisplayAvailable = ensureVirtualDisplayForHeadlessServe({
    isServeMode: state.isServeMode
  })
  // Fail serve before displayless Ozone initialization can SIGSEGV (#17615).
  if (state.isServeMode && !state.headlessBrowserDisplayAvailable) {
    process.stderr.write(`${missingLinuxDisplayMessage(true)}\n`)
    app.exit(1)
  }
  initializeSyntheticTitleRuntime()
  registerGpuLifecycleHandlers()
  return true
}
