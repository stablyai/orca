import { app, nativeTheme, powerMonitor, shell } from 'electron'
import { seedClaudePinnedPtyRegistry } from '../claude-accounts/claude-pty-account-registries-startup'
import { performance } from 'node:perf_hooks'
import { initializeSharedCodexServerRollout } from '../codex/app-server/shared-servers/codex-shared-server-rollout'
import { prepareBunAotRuntimeForBoot, startBunAotRuntimeLifecycle } from '../ipc/bun-aot-runtime'
import { prepareNodeTerminalFastPath } from '../runtime/node-terminal-fast-path'
import { shouldLoadRealtimeSchedulingGuard } from '../system/linux-rttime-limit'
import {
  attachRuntimeBrowserHost,
  configureBrowserAutomationWhenHubLoads,
  createAgentBrowserBridgeWithHub
} from './browser-hub-startup'
import {
  readLiveProcessMetricDetails,
  startPreGoneCrashSampling
} from '../crash-reporting/process-exits/process-gone-diagnostics'
import {
  setMainMemorySpikeCounts,
  setMainMemorySpikeProcessMetrics
} from '../memory/main-memory-spike-capture'
import { registeredPtyCount } from '../memory/pty-registry'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { recordProcessGoneCrash } from './main-window/main-window-lifecycle-flags'
import { isGpuFallbackCrashCandidate } from '../crash-reporting/recovery/gpu-crash-fallback-decision'
import { mainProcessState as state } from './main-process-state'
import { mainWindow } from '../window/app-window-registry'
import { resolvePtyHolderWindow } from '../ipc/pty/delivery/pty-window-holder'
import { trackGpuProcessCrash } from '../telemetry/animation-offload-telemetry'
import { noteGpuCrashForAnimationOffload } from './animation-offload/animation-offload'
import { noteGpuProcessGone } from '../diagnostics/gpu-process-activity'
import { isNativeUpdateInstallUnderWay } from '../updater/updater-service-slot'
import { initializeMainProcessObservers, startUsageBackend } from './main-process-observers'
import { runAfterFirstWindowShown } from './main-window/first-window-deferral'
import {
  composeDesktopCore,
  type DesktopCoreNative
} from '../core-desktop/desktop-core-composition'
import { WORKTREE_TRASH_SWEEP_FALLBACK_MS } from '../core-desktop/desktop-core-deferred-maintenance'
import { recordDurableCrashBreadcrumb } from '../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import {
  showMainWindowFromTray,
  showMessageBoxOnMainWindow
} from './main-window/main-window-actions'
import { readInstalledBundleChange } from './quit/installed-bundle-replacement'
import { installedBundleRestart, isQuittingOrUpdating } from './quit/installed-bundle-restart'
import { createElectronRuntimeDesktopHostPorts } from '../host/electron-runtime-host-ports'
import type { Store } from '../persistence/loading-store/store'
import type { RuntimeDesktopWindowStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { windowHearsPty } from '../runtime/client/events/window-relay-guard'
import { getWslHostService } from '../wsl/host-lifecycle/wsl-host-service-instance'

function getDesktopWindowStatus(): RuntimeDesktopWindowStatus {
  const activation = state.desktopActivationGate
  if (!activation) {
    return 'available'
  }
  const value = activation.getState()
  return value === 'ready' ? 'openable' : value
}

function startProcessCrashObservers(): void {
  setMainMemorySpikeCounts(() => ({
    openChats: getStructuredAgentSessionHost()?.reads.openConversationCount() ?? 0,
    workspaces: Object.keys(state.store?.getAllWorktreeMeta() ?? {}).length,
    projects: state.store?.getRepos().length ?? 0,
    bots: state.store?.getBots().length ?? 0,
    terminals: registeredPtyCount()
  }))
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
      void noteGpuCrashForAnimationOffload()
      trackGpuProcessCrash(details.reason)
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

function startThemeAndSpeech(store: Store, fallbackMs: number): void {
  // Load the dictation model after first paint only when voice dictation is enabled.
  runAfterFirstWindowShown(() => {
    let warmupStarted = false
    const startWarmupOnce = (): void => {
      if (warmupStarted) {
        return
      }
      const voice = store.getSettings().voice
      if (!voice?.enabled || !voice.sttModel) {
        return
      }
      warmupStarted = true
      void import('../speech/speech-model-warmup')
        .then(({ startSpeechModelWarmup }) => {
          app.on('browser-window-focus', startSpeechModelWarmup(store))
        })
        .catch((error: unknown) => {
          warmupStarted = false
          console.warn('[speech] Could not load speech model warmup:', error)
        })
    }
    store.onSettingsChanged((updates) => {
      if ('voice' in updates) {
        startWarmupOnce()
      }
    })
    startWarmupOnce()
  }, fallbackMs)
  runAfterFirstWindowShown(() => {
    void import('../claude/theme-sync/claude-code-theme-sync-schedule')
      .then(({ startClaudeCodeThemeSync }) => {
        startClaudeCodeThemeSync({
          getSettings: () => store.getSettings(),
          onSettingsChanged: (listener) => store.onSettingsChanged(listener),
          systemPrefersDark: () => nativeTheme.shouldUseDarkColors,
          onSystemThemeChanged: (listener) => nativeTheme.on('updated', listener),
          onAppFocused: (listener) => app.on('browser-window-focus', listener),
          userDataPath: app.getPath('userData')
        })
      })
      .catch((error: unknown) =>
        console.warn('[claude] Could not load Claude Code theme sync:', error)
      )
  }, fallbackMs)
  nativeTheme.themeSource = store.getSettings().theme ?? 'system'
}

function getMaintenanceActiveWorktreeIds(): readonly (string | undefined)[] {
  const awake = state.agentAwakeService
  const active = [...(awake?.getMaintenanceActiveWorktreeIds() ?? [])]
  // When keep-awake is Off/On on Windows, the WSL watcher is stopped; treat a ready WSL host as active so idle-only maintenance never races unobserved WSL agents on shared drives.
  if (
    process.platform === 'win32' &&
    awake?.getStatus().mode !== 'auto' &&
    (getWslHostService()
      ?.getStatuses()
      .some((host) => host.state === 'ready') ??
      false)
  ) {
    active.push(undefined)
  }
  return active
}

function desktopCoreNative(store: Store): DesktopCoreNative {
  return {
    isQuitting: () => state.isQuitting,
    isNativeUpdateInstallUnderWay,
    isServeMode: () => state.isServeMode,
    servedOrcaProfileId: () => state.activeOrcaProfile?.profile.id,
    openExternal: (url) => shell.openExternal(url),
    startObservers: () => initializeMainProcessObservers(store),
    getWorkingAgentCount: () => getMaintenanceActiveWorktreeIds().length,
    getMaintenanceActiveWorktreeIds,
    isOnBatteryPower: () => powerMonitor.isOnBatteryPower(),
    subscribeBattery: (listener) => {
      powerMonitor.on('on-battery', listener)
      return () => powerMonitor.off('on-battery', listener)
    },
    startUsageBackend,
    desktopHost: createElectronRuntimeDesktopHostPorts({
      getDesktopWindowStatus,
      sendTerminalSideEffects: (batch) => {
        if (!windowHearsPty(batch.ptyId)) {
          return
        }
        ;(resolvePtyHolderWindow(batch.ptyId) ?? mainWindow())?.webContents.send(
          'pty:sideEffect',
          batch
        )
      },
      attachBrowserHost: attachRuntimeBrowserHost,
      headlessServer: state.isServeMode
    }),
    createAgentBrowserBridge: createAgentBrowserBridgeWithHub,
    configureBrowserAutomation: configureBrowserAutomationWhenHubLoads,
    afterFirstWindowShown: runAfterFirstWindowShown,
    startThemeAndSpeech: (fallbackMs) => startThemeAndSpeech(store, fallbackMs),
    startCrashObservers: startProcessCrashObservers
  }
}

function startInstalledBundleReplacedWatch(fallbackMs: number): void {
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
  }, fallbackMs)
}

export async function initializeReadyRuntimeServices(): Promise<void> {
  // Why first: daemon reconciliation and pane labels read the restored `--account` pins.
  await seedClaudePinnedPtyRegistry(app.getPath('userData'))
  const store = state.store
  if (!store) {
    throw new Error('Store must be initialized before ready services')
  }
  const codexRolloutReady = initializeSharedCodexServerRollout(
    app.getVersion(),
    store.getSettings().telemetry?.installId ?? null
  )
  // Resolve installed Bun AOT binary in parallel with Codex rollout before composeDesktopCore spawns helpers.
  const bunAotReady = prepareBunAotRuntimeForBoot(store)
  const nodeTerminalsReady = prepareNodeTerminalFastPath(store, {
    userDataPath: app.getPath('userData'),
    appVersion: app.getVersion(),
    isPackaged: app.isPackaged
  })
  // Renderers fork from zygotes that exist already, so this must land before the first window.
  if (process.platform === 'linux' && (await shouldLoadRealtimeSchedulingGuard())) {
    const { refuseRealtimeSchedulingUnderZeroRtTime } =
      await import('./linux-runtime/linux-realtime-scheduling-guard')
    await refuseRealtimeSchedulingUnderZeroRtTime()
  }
  await Promise.all([codexRolloutReady, bunAotReady, nodeTerminalsReady])
  await composeDesktopCore(state.core, {
    store,
    paths: {
      userData: app.getPath('userData'),
      home: app.getPath('home'),
      isPackaged: app.isPackaged
    },
    native: desktopCoreNative(store),
    awaitLocalPtyProviderStartup: () => state.localPtyProviderStartupReady,
    registerCleanup: (cleanup) => app.once('will-quit', cleanup)
  })
  // Start Bun AOT boot telemetry, pruning, update pre-staging, and self-heal on both desktop and serve.
  await startBunAotRuntimeLifecycle(store)
  // Offer a restart once the bundle on disk stops matching this process, before a lazy chunk fails.
  startInstalledBundleReplacedWatch(WORKTREE_TRASH_SWEEP_FALLBACK_MS)
}
