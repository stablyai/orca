import { app } from 'electron'
import { performance } from 'node:perf_hooks'
import { errorMessage } from '#shared/errors/error-message'
import {
  ensureActiveOrcaProfile,
  type ActiveOrcaProfileState
} from '../orca-profiles/profile-index-store'
import { scheduleSecretProtectionGapReport } from '../host/deferred-secret-protection-report'
import { hasAppImagePathEnvironment } from '../cli/appimage/appimage-runtime-identity'
import { logStartupMilestone } from '../diagnostics/startup-diagnostics'
import { mainProcessState as state } from './main-process-state'
import { mainWindow } from '../window/app-window-registry'
import { runAfterFirstWindowShown } from './main-window/first-window-deferral'
import { setMainMemorySpikeProcessMetrics } from '../memory/main-memory-spike-capture'
import {
  readLiveProcessMetricDetails,
  startPreGoneCrashSampling
} from '../crash-reporting/process-exits/process-gone-diagnostics'
import { recordProcessGoneCrash } from './main-window/main-window-lifecycle-flags'
import { isGpuFallbackCrashCandidate } from '../crash-reporting/recovery/gpu-crash-fallback-decision'
import { noteGpuProcessGone } from '../diagnostics/gpu-process-activity'
import { WORKTREE_TRASH_SWEEP_FALLBACK_MS } from '../core-desktop/desktop-core-deferred-maintenance'
import { recordDurableCrashBreadcrumb } from '../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import {
  showMainWindowFromTray,
  showMessageBoxOnMainWindow
} from './main-window/main-window-actions'
import { readInstalledBundleChange } from './quit/installed-bundle-replacement'
import { installedBundleRestart, isQuittingOrUpdating } from './quit/installed-bundle-restart'

function reconcileManagedWslCli(canonicalUserDataPath: string): Promise<void> {
  return import('../cli/wsl/wsl-cli-registration-reconciliation')
    .then(async ({ logWslCliReconciliationResults, reconcileManagedWslCliRegistrations }) => {
      const results = await reconcileManagedWslCliRegistrations({
        isPackaged: app.isPackaged,
        userDataPath: canonicalUserDataPath,
        appVersion: app.getVersion()
      })
      logWslCliReconciliationResults(results)
      state.managedWslCliReconciliationStatus = 'settled'
    })
    .catch((error) => {
      state.managedWslCliReconciliationStatus = 'failed'
      console.warn(
        '[wsl-cli] Managed registration reconciliation discovery failed:',
        errorMessage(error)
      )
    })
}

/** Loads the repair once `startAfter` settles; both waits are published up front so Git cannot pass them early. */
function reconcileManagedWslCliAfter(
  startAfter: Promise<void>,
  canonicalUserDataPath: string
): void {
  state.managedWslCliReconciliationReady = startAfter.then(() =>
    reconcileManagedWslCli(canonicalUserDataPath)
  )
  state.managedWslCliStartupBarrierReady = startAfter
    .then(() => import('./wsl-startup/wsl-cli-reconciliation-startup-barrier'))
    .then(
      ({ createWslCliReconciliationStartupBarrier }) =>
        createWslCliReconciliationStartupBarrier(state.managedWslCliReconciliationReady),
      (error) => console.warn('[wsl-cli] Could not load the startup barrier:', errorMessage(error))
    )
}

export async function initializeDesktopProfile(
  canonicalUserDataPath: string,
  reconcileWslCliAfter?: Promise<void>
): Promise<ActiveOrcaProfileState> {
  // Managed WSL launchers live outside the bundle; reconcile launcher/bridge compatibility after app updates.
  if (process.platform === 'win32' && app.isPackaged) {
    state.managedWslCliReconciliationStatus = 'pending'
    if (reconcileWslCliAfter) {
      reconcileManagedWslCliAfter(reconcileWslCliAfter, canonicalUserDataPath)
    } else {
      state.managedWslCliReconciliationReady = reconcileManagedWslCli(canonicalUserDataPath)
      const { createWslCliReconciliationStartupBarrier } =
        await import('./wsl-startup/wsl-cli-reconciliation-startup-barrier')
      state.managedWslCliStartupBarrierReady = createWslCliReconciliationStartupBarrier(
        state.managedWslCliReconciliationReady
      )
    }
  } else {
    state.managedWslCliReconciliationStatus = 'settled'
    state.managedWslCliReconciliationReady = Promise.resolve()
    state.managedWslCliStartupBarrierReady = Promise.resolve()
  }
  const profile = ensureActiveOrcaProfile()
  state.activeOrcaProfile = profile
  return profile
}

export function scheduleDesktopSecretReport(dataFile: string): void {
  // Wait for profile-sidecar location, then defer potentially blocking OS-keyring probes past first paint (STA-5765).
  scheduleSecretProtectionGapReport({
    dataFile,
    force: process.env.ORCA_ALWAYS_REPORT_SECRET_PROTECTION === '1',
    deferUntilFirstWindow: !state.isServeMode,
    skipInDevelopment: !app.isPackaged
  })
}

export function startDesktopCrashObservers(): void {
  setMainMemorySpikeProcessMetrics(readLiveProcessMetricDetails)
  // Sample live processes: gone-time metrics omit dead children and already-released memory.
  startPreGoneCrashSampling()
  app.on('child-process-gone', (_event, details) => {
    recordProcessGoneCrash('child', details.type, details.reason, details.exitCode ?? null, {
      name: details.name,
      serviceName: details.serviceName,
      systemErrorCode: details.systemErrorCode,
      type: details.type
    })
    if (details.type === 'GPU' && details.reason !== 'clean-exit') {
      noteGpuProcessGone()
    }
    if (
      isGpuFallbackCrashCandidate({
        platform: process.platform,
        processType: details.type,
        reason: details.reason
      })
    ) {
      const crashedAt = performance.now()
      void state.gpuCrashDiagnostics?.record()
      void import('./gpu-recovery/gpu-lifecycle')
        .then(({ handleGpuChildCrash }) =>
          handleGpuChildCrash(details.reason, details.exitCode ?? null, crashedAt)
        )
        .catch((error: unknown) =>
          console.warn('[gpu] Could not load GPU child crash handler:', error)
        )
    }
  })
}

export function startInstalledBundleReplacedWatch(): void {
  if (!app.isPackaged) {
    return
  }
  runAfterFirstWindowShown(() => {
    void import('./quit/installed-bundle-replaced-prompt')
      .then(({ createInstalledBundleReplacedWatch }) => {
        const watch = createInstalledBundleReplacedWatch({
          readChange: readInstalledBundleChange,
          isQuitting: isQuittingOrUpdating,
          showMessageBox: (options) => {
            const win = mainWindow()
            if (win && !win.isDestroyed()) {
              showMainWindowFromTray()
            }
            return showMessageBoxOnMainWindow(options)
          },
          restart: () => {
            // Shares the renderer-exit relaunch guard so accepting during its quit cannot register twice.
            void installedBundleRestart.requestRestart().catch((error: unknown) => {
              console.warn('[app] Failed to restart for replaced bundle:', error)
            })
          },
          recordBreadcrumb: (change) =>
            recordDurableCrashBreadcrumb('installed_bundle_replaced', {
              runningVersion: change.runningVersion,
              installedVersion: change.installedVersion
            })
        })
        app.on('browser-window-focus', watch.onAppFocused)
      })
      .catch((error: unknown) =>
        console.warn('[startup] Could not load installed bundle replaced watch:', error)
      )
  }, WORKTREE_TRASH_SWEEP_FALLBACK_MS)
}

export async function repairDesktopInstallBeforeWindow(): Promise<void> {
  const { repairKnownPoisonedInstallDirBeforeWindow } =
    await import('./windows-install-permissions/windows-install-dir-acl-recovery')
  const aclGate = await repairKnownPoisonedInstallDirBeforeWindow({
    isServeMode: false,
    userDataPath: app.getPath('userData'),
    appVersion: app.getVersion()
  })
  if (aclGate !== 'not-marked' && aclGate !== 'skipped') {
    logStartupMilestone('install-dir-acl-repair-blocking-done', { mode: aclGate })
  }
}

export async function prepareDesktopAppImageCopy(): Promise<void> {
  const { startAppImageCopyPreExtraction } =
    await import('../cli/appimage/appimage-copy-pre-extraction')
  void startAppImageCopyPreExtraction()
}

export async function startBackendDesktop(
  canonicalUserDataPath: string,
  firstWindowOpenSettled: Promise<void>
): Promise<ActiveOrcaProfileState> {
  const profile = await initializeDesktopProfile(canonicalUserDataPath, firstWindowOpenSettled)
  scheduleDesktopSecretReport(profile.dataFile)
  startDesktopCrashObservers()
  startInstalledBundleReplacedWatch()
  if (process.platform === 'win32') {
    await repairDesktopInstallBeforeWindow()
  } else if (process.platform === 'linux' && hasAppImagePathEnvironment()) {
    await prepareDesktopAppImageCopy()
  }
  return profile
}
