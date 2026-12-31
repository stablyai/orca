import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import type { Store } from '../persistence/loading-store/store'
import { agentHookServer } from '../agent-hooks/server/agent-hook-server'
import { setBunAotRuntimeHealthSink } from '../bun-runtime/bun-aot-runtime-health'
import { setWindowsClaudeHookHelperTelemetry } from '../claude/hooks/windows-hook-helper-state'
import {
  dedupeCodexSharedServerProblemTelemetry,
  setCodexServerLaunchTelemetry,
  setCodexServerStartedTelemetry,
  setCodexSharedServerProblemTelemetry
} from '../codex/app-server/codex-server-launch-telemetry'
import { setCodexTrustGrantTelemetry } from '../codex/trust/grants/codex-trust-grant-telemetry'
import {
  getLastRustPtyHostLaunchStatus,
  setRustPtyHostLaunchObserver,
  type RustPtyHostLaunchStatus
} from '../pty/rust-pty-host/rust-pty-launch-status'
import { privateAntigravityAccountsEnabled } from '../antigravity/accounts/agy-account-selection'
import { bindAgyAccountResults, bindAgyLoginWay } from '../telemetry/agy-account-result'
import { isInstallSampled } from '../telemetry/event-sampling'
import { isBeforeSharingResumed } from '../telemetry/consent'
import { isTelemetryEnabled, track } from '../telemetry/client'
import { initCohortClassifier } from '../telemetry/cohort-classifier'
import { initOnboardingCohortClassifier } from '../telemetry/onboarding-cohort-classifier'
import { trackRustNativeDaemonLaunch } from '../telemetry/rust-native-daemon-telemetry'

export type ProfileStateAuthorityTelemetry = Omit<
  EventProps<'profile_state_authority_selected'>,
  'authority_mode'
> & {
  authority_mode?: EventProps<'profile_state_authority_selected'>['authority_mode']
}

/** Wires Codex app-server launch, start, and problem telemetry into the active telemetry client. */
export function registerCodexServerTelemetry(): void {
  const codexModesTracked = new Set<string>()
  setCodexServerLaunchTelemetry((mode, reason) => {
    const key = reason ? `${mode}:${reason}` : mode
    if (codexModesTracked.has(key) || !isTelemetryEnabled()) {
      return
    }
    codexModesTracked.add(key)
    track('codex_server_launched', reason ? { mode, reason } : { mode })
  })
  setCodexServerStartedTelemetry((mode, relayed) => {
    if (!isTelemetryEnabled()) {
      return false
    }
    track('codex_server_started', { mode, relayed })
    return true
  })
  setCodexSharedServerProblemTelemetry(
    dedupeCodexSharedServerProblemTelemetry(isTelemetryEnabled, (props) =>
      track('codex_shared_server_problem', props)
    )
  )
}

/** Installs cohort readers and all injected telemetry sinks; shared by normal and backend modes. */
export function installTelemetryReporters(
  store: Store,
  options?: { profileStateStartup?: ProfileStateAuthorityTelemetry | null }
): () => void {
  const agySampled = () =>
    isTelemetryEnabled() &&
    isInstallSampled(store.getSettings().telemetry?.installId ?? null, 'agy-account', 0.01)
  bindAgyLoginWay((props) => agySampled() && track('agy_login_way', props))
  bindAgyAccountResults(
    store,
    () => privateAntigravityAccountsEnabled() && agySampled(),
    (summary) => {
      if (!isBeforeSharingResumed(store.getSettings().telemetry, summary.usage_day)) {
        track('agy_account_result', summary)
      }
    }
  )
  initCohortClassifier(store)
  initOnboardingCohortClassifier(store)
  setBunAotRuntimeHealthSink({
    isEnabled: isTelemetryEnabled,
    track: (payload) => track('bun_aot_runtime_health', payload)
  })
  // Inject tracking because plain-Node daemon/CLI imports of pty-backend cannot load Electron telemetry.
  const reportRustPtyHostLaunch = (status: RustPtyHostLaunchStatus): void => {
    trackRustNativeDaemonLaunch({
      daemon: 'terminal_host',
      outcome: status.outcome,
      reason: status.reason,
      ...(status.detail ? { detail: status.detail } : {})
    })
  }
  setRustPtyHostLaunchObserver(reportRustPtyHostLaunch)
  const existingRustPtyHostLaunch = getLastRustPtyHostLaunchStatus()
  if (existingRustPtyHostLaunch) {
    reportRustPtyHostLaunch(existingRustPtyHostLaunch)
  }
  registerCodexServerTelemetry()
  const profileStateStartup = options?.profileStateStartup
  if (profileStateStartup) {
    track('profile_state_authority_selected', {
      backend: profileStateStartup.backend,
      classification: profileStateStartup.classification,
      authority_mode: profileStateStartup.authority_mode ?? 'sqlite-established',
      runtime: profileStateStartup.runtime,
      migrated: profileStateStartup.migrated
    })
  }
  // Inject tracking because plain-Node CLI imports cannot load the telemetry client.
  setWindowsClaudeHookHelperTelemetry((reason, program) =>
    track('windows_claude_hook_helper_checked', { program, reason })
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
  agentHookServer.setTransportInterferenceListener((report) => {
    track('agent_hook_transport_blocked', { count: report.count })
  })
  agentHookServer.setLateHookListener((report) => {
    track('agent_hook_ran_long', report)
  })

  return () => {
    setBunAotRuntimeHealthSink(null)
    setRustPtyHostLaunchObserver(null)
    setCodexServerLaunchTelemetry(undefined)
    setCodexServerStartedTelemetry(undefined)
    setCodexSharedServerProblemTelemetry(undefined)
    setWindowsClaudeHookHelperTelemetry(() => {})
    setCodexTrustGrantTelemetry(() => {})
    agentHookServer.setTransportInterferenceListener(null)
    agentHookServer.setLateHookListener(null)
  }
}
