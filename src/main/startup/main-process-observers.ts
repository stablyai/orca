import { app, powerMonitor } from 'electron'
import type { Store } from '../persistence/loading-store/store'
import type { UsageWorktreeHistory } from '../usage/worktree-attribution/usage-worktree-history'
import type { AutomationUsageClient } from '../../shared/backend/backend-service-contract'
import { BackendSupervisor } from '../backend-desktop/backend-supervisor'
import { provideHostUsageAnalytics } from '../usage/host-usage-analytics'
import { BACKEND_PUBLIC_USAGE_METHOD } from '../../shared/backend/backend-service-contract'
import { AgentAwakeService } from '../power/agent-awake-service'
import { bindAgentAwakeToHookStatus } from '../power/agent-awake-hook-status-binding'
import { normalizeComputerAwakeMode } from '../../shared/app-lifecycle/computer-awake-mode'
import { registerSystemResumeBroadcast } from '../power/system-resume-broadcast'
import { subscribeSystemPowerLifecycle } from '../power/system-power-lifecycle'
import { startPRRefreshEaseMonitor } from '../power/pr-refresh-ease-monitor'
import { recordWakeSignal } from '../power/wake-signal-clock'
import { installBackgroundRunAwakeHold } from '../power/background-run-awake-hold'
import { holdPowerSaveBlocker } from '../power/power-save-blocker-hold'
import { holdWindowsAwakeWithFallback } from '../power/windows-power-request'
import { isKeepAwakeBlockedByTeam } from '../power/keep-awake-team-policy'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../shared/orca-profiles/orca-cloud-team-policy'
import { onTeamFeatureBlockChanged } from '../orca-profiles/cloud-auth/active-team-capabilities'
import { NOTIFICATIONS_DESKTOP_PRESENCE_RUNTIME_CAPABILITY } from '../../shared/app-lifecycle/presence/desktop-client-presence'
import { readDesktopAwayState } from '../notifications/desktop-away-state'
import {
  listCapableSharedControlSockets,
  startDesktopPresenceReporter
} from '../notifications/desktop-presence-reporter'
import { onRemoteRuntimeConnectionReady } from '../ipc/runtime-environments/connections/runtime-environment-connection-ready'
import { onRuntimeEnvironmentStatusPublished } from '../ipc/runtime-environments/status/runtime-environment-status-owner'
import { agentHookServer } from '../agent-hooks/server/agent-hook-server'
import { initTelemetry, isTelemetryEnabled, track } from '../telemetry/client'
import { setBunAotRuntimeHealthSink } from '../runtime/bun-aot-runtime-health'
import { trackRustNativeDaemonLaunch } from '../telemetry/rust-native-daemon-telemetry'
import {
  getLastRustPtyHostLaunchStatus,
  setRustPtyHostLaunchObserver,
  type RustPtyHostLaunchStatus
} from '../pty/rust-pty-host/pty-backend'
import { setCodexTrustGrantTelemetry } from '../codex/trust/grants/codex-trust-grant-telemetry'
import { setWindowsClaudeHookHelperTelemetry } from '../claude/hooks/windows-hook-helper-state'
import {
  dedupeCodexSharedServerProblemTelemetry,
  setCodexServerLaunchTelemetry,
  setCodexServerStartedTelemetry,
  setCodexSharedServerProblemTelemetry
} from '../codex/app-server/codex-server-launch-telemetry'
import { initObservability } from '../observability/index'
import { recordDurableCrashBreadcrumb } from '../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import { reportPreviousHangDetection } from '../hang-watchdog/previous-hang-detection'
import type { NativeHangTelemetry } from '../hang-watchdog/previous-native-hang-telemetry'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'
import { mainProcessState as state } from './main-process-state'
import { runAfterFirstWindowShown } from './main-window/first-window-deferral'
import { initializeSyntheticTitleRuntime } from './main-window/synthetic-title-runtime'

const TELEMETRY_CLIENT_START_FALLBACK_MS = 15_000

function feedWakeSignalClock(): () => void {
  const onResume = (): void => recordWakeSignal('resume')
  const onUnlock = (): void => recordWakeSignal('unlock-screen')
  powerMonitor.on('resume', onResume)
  powerMonitor.on('unlock-screen', onUnlock)
  return () => {
    powerMonitor.off('resume', onResume)
    powerMonitor.off('unlock-screen', onUnlock)
  }
}

/** Main's power, presence, awake, telemetry and hang observers; core observers start in composition. */
export function initializeMainProcessObservers(store: Store): void {
  state.unsubscribeSystemResumeBroadcast = registerSystemResumeBroadcast()
  if (process.platform === 'darwin') {
    state.unsubscribeWakeSignalClock = feedWakeSignalClock()
  }
  // Bots' Tidy-up and Look around hold off idle sleep while they run; display sleep is fine where the OS allows it.
  installBackgroundRunAwakeHold(() => {
    if (isKeepAwakeBlockedByTeam()) {
      return () => {}
    }
    return process.platform === 'win32'
      ? holdWindowsAwakeWithFallback('An Orca bot is working')
      : holdPowerSaveBlocker('prevent-app-suspension')
  })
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
  if (process.platform === 'linux') {
    // Chromium 156 lazily sends ext_idle_notifier_v1.get_idle_notification(5000) without calling
    // connection_->Flush(); warming up before window creation lets first-window Wayland traffic flush it.
    try {
      powerMonitor.getSystemIdleTime()
    } catch {
      // Best-effort warmup must never fail startup.
    }
  }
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
  initializeSyntheticTitleRuntime()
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
    unsubscribeHookStatus()
    unsubscribeKeepAwakePolicy()
    stopWslHostAgentAwake?.()
    stopWslHostAgentAwake = null
  }
  // Initialize before IPC/renderers can track; the telemetry client gates dev/disabled cases itself.
  // Load the SDK after first paint (#35752); headless serve and GPU failures never show a window.
  initTelemetry(store, (start) =>
    runAfterFirstWindowShown(start, TELEMETRY_CLIENT_START_FALLBACK_MS)
  )
  setBunAotRuntimeHealthSink({
    isEnabled: isTelemetryEnabled,
    track: (payload) => track('bun_aot_runtime_health', payload)
  })
  // Inject tracking because plain-Node daemon/CLI imports of pty-backend cannot load Electron telemetry.
  const reportMainRustPtyHostLaunch = (status: RustPtyHostLaunchStatus): void => {
    trackRustNativeDaemonLaunch({
      daemon: 'terminal_host',
      outcome: status.outcome,
      reason: status.reason,
      ...(status.detail ? { detail: status.detail } : {})
    })
  }
  setRustPtyHostLaunchObserver(reportMainRustPtyHostLaunch)
  const existingRustPtyHostLaunch = getLastRustPtyHostLaunchStatus()
  if (existingRustPtyHostLaunch) {
    reportMainRustPtyHostLaunch(existingRustPtyHostLaunch)
  }
  const codexModesTracked = new Set<string>()
  setCodexServerLaunchTelemetry((mode, reason) => {
    const key = reason ? `${mode}:${reason}` : mode
    if (
      !codexModesTracked.has(key) &&
      track('codex_server_launched', reason ? { mode, reason } : { mode })
    ) {
      codexModesTracked.add(key)
    }
  })
  setCodexServerStartedTelemetry((mode, relayed) =>
    track('codex_server_started', { mode, relayed })
  )
  setCodexSharedServerProblemTelemetry(
    dedupeCodexSharedServerProblemTelemetry(isTelemetryEnabled, (props) =>
      track('codex_shared_server_problem', props)
    )
  )
  const profileStateStartup = state.profileStateStartup
  if (profileStateStartup) {
    track('profile_state_authority_selected', {
      backend: profileStateStartup.backend,
      classification: profileStateStartup.classification,
      authority_mode: 'sqlite-established',
      runtime: profileStateStartup.runtime,
      migrated: profileStateStartup.migrated
    })
  }
  // Inject tracking because plain-Node CLI imports cannot load the telemetry client.
  setWindowsClaudeHookHelperTelemetry((reason) =>
    track('windows_claude_hook_helper_checked', { reason })
  )
  setCodexTrustGrantTelemetry(({ outcome, hostKind, lane, reason, errorClass, verifyClass }) => {
    track('codex_trust_grant', {
      outcome,
      host_kind: hostKind,
      lane,
      ...(reason !== undefined ? { fallback_reason: reason } : {}),
      ...(errorClass !== undefined ? { error_class: errorClass } : {}),
      ...(verifyClass !== undefined ? { verify_class: verifyClass } : {})
    })
  })
  // Initialize the independent error-tracking sink before any IPC/runtime span; it enforces diagnostics/privacy gates internally.
  initObservability()
  recordDurableCrashBreadcrumb('main_process_lifecycle_started', {
    packaged: app.isPackaged,
    platform: process.platform
  })
  const previousHang = reportPreviousHangDetection(getCanonicalUserDataPath())
  state.hangDetection = previousHang.marker
  const { unrecoveredStall } = previousHang
  if (unrecoveredStall && state.crashReports) {
    const store = state.crashReports
    void import('../hang-watchdog/previous-unrecovered-stall-import')
      .then(({ trackUnrecoveredStallImport }) => {
        trackUnrecoveredStallImport(
          import('../hang-watchdog/unrecovered-stall-report')
            .then(async ({ importUnrecoveredStallReport }) =>
              (await importUnrecoveredStallReport(store, unrecoveredStall))
                ? unrecoveredStall.detectedAt
                : null
            )
            .catch((error) => {
              console.warn('[hang-watchdog] Failed to record unrecovered stall:', error)
              return null
            })
        )
      })
      .catch((error) => {
        console.warn('[hang-watchdog] Failed to load unrecovered stall tracker:', error)
      })
  }
  if (state.hangDetection) {
    const marker = state.hangDetection
    const report = (details: NativeHangTelemetry): void => {
      track('main_thread_hang_detected', {
        unresponsive_ms: Math.round(marker.unresponsiveMs),
        self_recovered: marker.selfRecovered,
        ...(marker.appVersion ? { detected_app_version: marker.appVersion } : {}),
        ...details
      })
    }
    if (process.platform === 'darwin') {
      void import('../hang-watchdog/previous-native-hang-telemetry')
        .then(({ readPreviousNativeHangTelemetry }) =>
          readPreviousNativeHangTelemetry(getCanonicalUserDataPath(), marker)
        )
        .then(report, () => report({}))
    } else {
      report({})
    }
  }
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
