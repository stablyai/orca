import { app, powerMonitor } from 'electron'
import type { Store } from '../persistence/loading-store/store'
import type { UsageWorktreeHistory } from '../usage/worktree-attribution/usage-worktree-history'
import type { AutomationUsageClient } from '#shared/backend/backend-service-contract'
import { BackendSupervisor } from '../backend-desktop/backend-supervisor'
import { provideHostUsageAnalytics } from '../usage/host-usage-analytics'
import { BACKEND_PUBLIC_USAGE_METHOD } from '#shared/backend/backend-service-contract'
import { onMacDriveMounted } from '../ipc/runtime-client/mac-drive-mounts'
import { AgentAwakeService } from '../power/agent-awake-service'
import { bindAgentAwakeToHookStatus } from '../power/agent-awake-hook-status-binding'
import { normalizeComputerAwakeMode } from '#shared/app-lifecycle/computer-awake-mode'
import { registerSystemResumeBroadcast } from '../power/system-resume-broadcast'
import { subscribeSystemPowerLifecycle } from '../power/system-power-lifecycle'
import { startPRRefreshEaseMonitor } from '../power/pr-refresh-ease-monitor'
import { recordWakeSignal } from '../power/wake-signal-clock'
import { installBackgroundRunAwakeHold } from '../power/background-run-awake-hold'
import { holdDesktopForBackgroundRun } from '../power/desktop-background-run-hold'
import { isKeepAwakeBlockedByTeam } from '../power/keep-awake-team-policy'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'
import { onTeamFeatureBlockChanged } from '../orca-profiles/cloud-auth/active-team-capabilities'
import { NOTIFICATIONS_DESKTOP_PRESENCE_RUNTIME_CAPABILITY } from '#shared/app-lifecycle/presence/desktop-client-presence'
import { readDesktopAwayState, warmDesktopIdleMonitor } from '../notifications/desktop-away-state'
import {
  listCapableSharedControlSockets,
  startDesktopPresenceReporter
} from '../notifications/desktop-presence-reporter'
import { onRemoteRuntimeConnectionReady } from '../runtime/environments/connections/runtime-environment-connection-ready'
import { onRuntimeEnvironmentStatusPublished } from '../runtime/environments/status/runtime-environment-status-owner'
import { agentHookServer } from '../agent-hooks/server/agent-hook-server'
import { initTelemetry } from '../telemetry/client'
import { installTelemetryReporters, registerCodexServerTelemetry } from './telemetry-reporters'
import { getDesktopCoreOwnerStatus } from './desktop-core-owner-store'
import { initializeMainObservabilityAndHangReporting } from './main-observability-hang-reporting'
import { mainProcessState as state } from './main-process-state'
import { runAfterFirstWindowShown } from './main-window/first-window-deferral'
import { mainWindow } from '../window/app-window-registry'
import { resolvePtyHolderWindow } from '../runtime/terminal/pty/pty-window-holder-bridge'
import { initializeSyntheticTitleRuntime } from './main-window/synthetic-title-runtime'

export { registerCodexServerTelemetry }

const TELEMETRY_CLIENT_START_FALLBACK_MS = 15_000

function feedMacWakeAndMountSignals(): () => void {
  const onResume = (): void => recordWakeSignal('resume')
  const onUnlock = (): void => recordWakeSignal('unlock-screen')
  powerMonitor.on('resume', onResume)
  powerMonitor.on('unlock-screen', onUnlock)
  const stopMounts = onMacDriveMounted(() => {
    void import('../filesystem/path-availability-watch').then((m) => m.lookForMissingPathsSoon())
  })
  return () => {
    powerMonitor.off('resume', onResume)
    powerMonitor.off('unlock-screen', onUnlock)
    stopMounts()
  }
}

/** Main's power, presence, awake, telemetry and hang observers; core observers start in composition. */
export function initializeMainProcessObservers(store: Store): void {
  state.unsubscribeSystemResumeBroadcast = registerSystemResumeBroadcast()
  if (process.platform === 'darwin') {
    state.unsubscribeWakeSignalClock = feedMacWakeAndMountSignals()
  }
  // Bots' Tidy-up and Look around hold off idle sleep while they run; display sleep is fine where the OS allows it.
  installBackgroundRunAwakeHold(holdDesktopForBackgroundRun)
  const prRefreshEase = startPRRefreshEaseMonitor()
  const stopPresenceReporter = startDesktopPresenceReporter({
    onSample: prRefreshEase.sample,
    readAway: (recentInputSeconds) => readDesktopAwayState(powerMonitor, recentInputSeconds),
    readIdleSeconds: () => {
      try {
        const idle = powerMonitor.getSystemIdleTime()
        return Number.isFinite(idle) && idle >= 0 ? idle : undefined
      } catch {
        return undefined
      }
    },
    listTargets: listCapableSharedControlSockets,
    subscribePowerEvents: ({ onSuspend, onResume, onLock, onUnlock }) => {
      const unsubscribePower = subscribeSystemPowerLifecycle({ onSuspend, onResume })
      powerMonitor.on('lock-screen', onLock)
      powerMonitor.on('unlock-screen', onUnlock)
      if (process.platform === 'darwin') {
        powerMonitor.on('user-did-become-active', onUnlock)
      }
      return () => {
        unsubscribePower()
        powerMonitor.off('lock-screen', onLock)
        powerMonitor.off('unlock-screen', onUnlock)
        if (process.platform === 'darwin') {
          powerMonitor.off('user-did-become-active', onUnlock)
        }
      }
    },
    subscribeReady: (onReady) => {
      app.on('browser-window-focus', onReady)
      const unsubscribeReady = onRemoteRuntimeConnectionReady(onReady)
      const unsubscribeStatus = onRuntimeEnvironmentStatusPublished((snapshot) => {
        if (
          snapshot.status?.capabilities?.includes(NOTIFICATIONS_DESKTOP_PRESENCE_RUNTIME_CAPABILITY)
        ) {
          onReady()
        }
      })
      return () => {
        app.off('browser-window-focus', onReady)
        unsubscribeReady()
        unsubscribeStatus()
      }
    }
  })
  state.stopDesktopPresenceReporter = () => {
    stopPresenceReporter()
    prRefreshEase.stop()
  }
  warmDesktopIdleMonitor(powerMonitor)
  state.agentAwakeService = new AgentAwakeService()
  state.agentAwakeService.setBlockedByTeam(isKeepAwakeBlockedByTeam())
  state.agentAwakeService.setKeepScreenOn(store.getSettings().keepScreenOn === true)
  state.agentAwakeService.setMode(
    normalizeComputerAwakeMode(
      store.getSettings().computerAwakeMode,
      store.getSettings().keepComputerAwakeWhileAgentsRun
    )
  )
  // Hydrated rows preserve UI only; only this runtime's live hook events may keep the machine awake.
  state.agentAwakeService.setStatuses([])
  const unsubscribeHookStatus = bindAgentAwakeToHookStatus(agentHookServer, state.agentAwakeService)
  const stopTitles = initializeSyntheticTitleRuntime(agentHookServer, {
    runtime: () => state.core.runtime,
    windowFor: (ptyId) => resolvePtyHolderWindow(ptyId) ?? mainWindow(),
    isVisible: (window) => window.isVisible() && !window.isMinimized(),
    getSettings: () => store.getSettings()
  })
  const unsubscribeKeepAwakePolicy = onTeamFeatureBlockChanged(
    ORCA_CLOUD_TEAM_POLICY_FLAGS.keepAwake,
    (blocked) => state.agentAwakeService?.setBlockedByTeam(blocked)
  )
  // WSL-host agents never reach the hook server; their host's own stream reports them on Windows.
  let stopWslHostAgentAwake: (() => void) | null = null
  let wslAwakeDisposed = false
  if (process.platform === 'win32') {
    const awakeService = state.agentAwakeService
    void import('../ipc/wsl/wsl-host-agent-awake-wiring')
      .then(({ startWslHostAgentAwake }) => {
        if (wslAwakeDisposed) {
          return
        }
        stopWslHostAgentAwake = startWslHostAgentAwake(awakeService)
      })
      .catch((error: unknown) =>
        console.warn('[power] Could not load WSL host agent-awake wiring:', error)
      )
  }
  state.unsubscribeAgentAwakeStatusChanges = () => {
    wslAwakeDisposed = true
    stopTitles()
    unsubscribeHookStatus()
    unsubscribeKeepAwakePolicy()
    stopWslHostAgentAwake?.()
    stopWslHostAgentAwake = null
  }
  // Initialize before IPC/renderers can track; the telemetry client gates dev/disabled cases itself.
  // Load the SDK after first paint (#35752); headless serve and GPU failures never show a window.
  initTelemetry(
    store,
    (start) => runAfterFirstWindowShown(start, TELEMETRY_CLIENT_START_FALLBACK_MS),
    {
      ...(getDesktopCoreOwnerStatus().disabledAfterFailure
        ? { desktopCoreOwner: 'main_after_backend_failure' as const }
        : {}),
      ...(state.isServeMode ? { isServeMode: true } : {})
    }
  )
  installTelemetryReporters(store, { profileStateStartup: state.profileStateStartup })
  initializeMainObservabilityAndHangReporting()
}

/** The usage utility process stays a main-owned child; core supplies its worktree history. */
export function startUsageBackend(usageWorktrees: UsageWorktreeHistory): {
  claudeUsage: AutomationUsageClient
  codexUsage: AutomationUsageClient
} {
  // Main owns the core here, serve mode included: never a runtime child, whatever the env switch says.
  const backend = new BackendSupervisor(usageWorktrees, { role: 'usage' })
  state.backend = backend
  // Paired clients get a renderer's usage privileges, never the automation-only methods.
  provideHostUsageAnalytics(
    (call) => backend.callControl(BACKEND_PUBLIC_USAGE_METHOD, call),
    () => app.getPath('userData')
  )
  return {
    claudeUsage: backend.automationClient('claudeUsage'),
    codexUsage: backend.automationClient('codexUsage')
  }
}
