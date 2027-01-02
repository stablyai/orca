// Treat renderer payloads as untrusted; track validates event schemas, while consent handlers narrow inputs, cap writes and derive provenance.

import type { IpcMainInvokeEvent } from 'electron'
import { loginSaves } from '../telemetry/claude-login-save'
import { unifiedSidebarMode } from '../telemetry/unified-sidebar-mode'
import { consumeConsentMutationToken } from '../telemetry/burst-cap'
import type { BrowserExtensionsBannerAssignmentReply } from '#shared/browser/extensions/browser-extensions-banner'
import { hasTrackedAgentDashboardActiveToday } from '../telemetry/agent-dashboard-active-days'
import { persistBannerAcknowledgeWithoutEmitting, setOptIn, track } from '../telemetry/client'
import { recordOpenPerformanceCount } from '../telemetry/open-performance-summary'
import { getCohortAtEmit } from '../telemetry/cohort-classifier'
import { getOnboardingCohortAtEmit } from '../telemetry/onboarding-cohort-classifier'
import { resolveConsent, type ConsentState } from '../telemetry/consent'
import type { Store } from '../persistence/loading-store/store'
import {
  isCohortExtendedEvent,
  isOnboardingEvent
} from '#shared/telemetry/telemetry-event-classification'
import type { EventName, EventProps } from '#shared/telemetry/telemetry-event-classification'
import type { OptInVia } from '#shared/telemetry/schemas/telemetry-property-schemas'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'

// Derive consent provenance synchronously from pre-mutation settings.
let storeRef: Store | null = null
let bannerInitializedStore: Store | null = null

const MAIN_OWNED_TELEMETRY_EVENTS = new Set<EventName>([
  'sidebar_choice_snapshot',
  'agent_dashboard_enabled',
  'unified_sidebar_changed',
  'new_agent_loader_changed',
  'agent_token_usage_daily',
  'native_chat_picker_accepts_daily',
  'browser_extension_installed',
  'browser_extension_used',
  'browser_extensions_banner_assigned',
  'app_starred_orca',
  'codex_history_move_status',
  'settings_file_status',
  'codex_history_copies_cleanup',
  'codex_legacy_history_import',
  'legacy_journal_retirement',
  'chat_move_result',
  'chat_history_cleanup_run',
  'deleted_chats_discard',
  'bot_agent_switch',
  'slack_question_card',
  'bot_workspace_cleanup_run',
  'main_window_launch_failed',
  'open_performance_summary',
  'daemon_adopted',
  'mac_daemon_start',
  'daemon_async_io_health',
  'daemon_audit_eligibility',
  'daemon_pty_cwd_denied',
  'daemon_pty_cwd_readable',
  'daemon_pty_cwd_denial_capture',
  'star_nag_outcome',
  'feature_interaction_usage_bucket_reached',
  'first_agent_interaction',
  'meaningful_activity_day',
  'native_chat_prompt_submitted',
  'native_chat_switch_outcome',
  'native_chat_send_cut',
  'opencode_account_removed_continued',
  'claude_added_model_refused',
  'managed_agent_update',
  'plugin_installed',
  'ssh_remote_runtime_resolved',
  'ssh_host_server_decided',
  'ssh_host_server_conversion',
  'ssh_host_server_deploy_failed',
  'ssh_host_server_runtime',
  'remote_outcomes_daily',
  'orchestration_outcomes_daily',
  'automation_runs_daily',
  'usage_daily',
  'agent_share_failed',
  'ssh_host_server_legacy_relay_bridge',
  'wsl_move',
  'wsl_move_orchestrator',
  'wsl_move_host_health',
  'wsl_hook_install',
  'wsl_account_delivery',
  'wsl_usage_snapshot',
  'automatic_account_switch_attempt',
  'automatic_account_switch_continued',
  'automation_limit_run_ended',
  'automatic_account_switch_limit_reached',
  'automatic_account_switching_setting_changed',
  'automatic_account_switch_provider_changed',
  'native_chat_early_continue',
  'claude_login_save_on_close',
  'account_sign_in_result',
  'antigravity_unreadable_usage_result',
  'antigravity_access_suspended',
  'codex_restart_result',
  'codex_account_restore',
  'windows_claude_hook_helper_checked',
  'agent_hook_ran_long',
  'agent_started',
  'terminal_agent_wake_outcome',
  'terminal_account_refused',
  'agent_hook_setup_ended',
  'agent_hook_first_heard',
  'agent_hook_setting_changed',
  'agent_hook_failed'
])

/** Only an existing user's first notice opt-out uses first_launch_banner; derive before writing consent. */
function deriveOptInVia(store: Store, incomingOptedIn: boolean): OptInVia {
  const telemetry = store.getSettings().telemetry
  const existedBefore = telemetry?.existedBeforeTelemetryRelease === true
  const currentOptedIn = telemetry?.optedIn

  // Renderer-provided opt-in cannot forge a first-notice opt-out provenance.
  if (existedBefore && currentOptedIn === null && incomingOptedIn === false) {
    return 'first_launch_banner'
  }

  return 'settings'
}

export type RegisterTelemetryHandlersOptions = {
  registrar: IpcHandleRegistrar
  /** Omitted in backend mode where main enforces full-trust renderer checks before forwarding. */
  isTrustedRenderer?: (sender: IpcMainInvokeEvent['sender']) => boolean
  /** Omitted in backend mode where main enforces visible window checks before forwarding. */
  isSenderWindowVisible?: (sender: IpcMainInvokeEvent['sender']) => boolean
  /** Backend mode queries main lazily only when a first assignment needs this fact. */
  hasInstalledBrowserExtensions?: () => Promise<boolean> | boolean
  /** Normal mode loads the install-store module before assignment so reading stays synchronous. */
  loadHasInstalledBrowserExtensions?: () => Promise<() => boolean>
}

export function registerTelemetryHandlers(
  store: Store,
  options: RegisterTelemetryHandlersOptions
): void {
  const {
    registrar,
    isTrustedRenderer,
    isSenderWindowVisible,
    hasInstalledBrowserExtensions,
    loadHasInstalledBrowserExtensions
  } = options
  loginSaves.track = (result) => track('claude_login_save_on_close', result)
  storeRef = store
  bannerInitializedStore = null
  const viewedThreads = new WeakSet<Electron.WebContents>()

  registrar.handle('telemetry:countOpen', (event, payload: unknown): void => {
    if (isTrustedRenderer && !isTrustedRenderer(event.sender)) {
      return
    }
    recordOpenPerformanceCount(payload)
  })

  registrar.handle(
    'telemetry:assignBrowserExtensionsBanner',
    async (event): Promise<BrowserExtensionsBannerAssignmentReply> => {
      if ((isTrustedRenderer && !isTrustedRenderer(event.sender)) || !storeRef) {
        return { status: 'not_ready' }
      }
      const needsInit = bannerInitializedStore !== storeRef
      const [bannerMod, reader] = await Promise.all([
        import('../telemetry/browser-extensions-banner'),
        needsInit && loadHasInstalledBrowserExtensions
          ? loadHasInstalledBrowserExtensions()
          : hasInstalledBrowserExtensions
      ])
      if (bannerInitializedStore !== storeRef) {
        bannerInitializedStore = storeRef
        bannerMod.initBrowserExtensionsBanner(storeRef, reader)
      }
      return bannerMod.assignBrowserExtensionsBanner()
    }
  )

  registrar.handle('telemetry:track', (event, name: unknown, props: unknown): boolean => {
    if (typeof name !== 'string') {
      return false
    }
    if (props !== null && props !== undefined && typeof props !== 'object') {
      return false
    }
    const eventName = name as EventName
    // Renderer IPC must not spoof outcomes reserved for main-owned events.
    if (MAIN_OWNED_TELEMETRY_EVENTS.has(eventName)) {
      return false
    }
    const threadsViewed = eventName === 'unified_sidebar_threads_viewed'
    if (
      (eventName === 'agent_dashboard_active' || threadsViewed) &&
      isSenderWindowVisible &&
      !isSenderWindowVisible(event.sender)
    ) {
      return false
    }
    if (threadsViewed) {
      if (
        (isTrustedRenderer && !isTrustedRenderer(event.sender)) ||
        unifiedSidebarMode(store.getSettings()) !== 'threads'
      ) {
        return false
      }
      if (viewedThreads.has(event.sender)) {
        return true
      }
    }
    // Inject cohort only where declared; strict event schemas reject extra fields.
    const baseProps = (props ?? {}) as Record<string, unknown>
    const withRepoCohort = isCohortExtendedEvent(eventName)
      ? { ...baseProps, ...getCohortAtEmit() }
      : baseProps
    const finalProps = isOnboardingEvent(eventName)
      ? { ...withRepoCohort, ...getOnboardingCohortAtEmit() }
      : withRepoCohort
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: track validates this IPC payload against its event schema before capture.
    const recorded = track(eventName, finalProps as EventProps<EventName>)
    if (threadsViewed && recorded) {
      viewedThreads.add(event.sender)
    }
    return (
      recorded ||
      (eventName === 'agent_dashboard_active' && hasTrackedAgentDashboardActiveToday(finalProps))
    )
  })

  registrar.handle('telemetry:setOptIn', (_event, optedIn: unknown): Promise<void> | void => {
    if (typeof optedIn !== 'boolean') {
      return
    }
    // Do not consume limited mutation tokens when no store can accept the write.
    if (!storeRef) {
      return
    }
    // Why no-op: a repeat opt-out must not re-emit telemetry_opted_out or rewrite settings.
    if (!optedIn && storeRef.getSettings().telemetry?.optedIn === false) {
      return
    }
    // Why opt-in only: a rate limit must never silently keep telemetry on after the user turns it off (#45214).
    if (optedIn && !consumeConsentMutationToken()) {
      return
    }
    // Read provenance before consent mutation changes the pending-notice state.
    const via = deriveOptInVia(storeRef, optedIn)
    return setOptIn(via, optedIn)
  })

  // Privacy UI cannot directly read main's environment-based telemetry blocks.
  registrar.handle('telemetry:getConsentState', (): ConsentState => {
    if (!storeRef) {
      // Missing settings cannot establish enabled consent.
      return { effective: 'pending_banner' }
    }
    return resolveConsent(storeRef.getSettings())
  })

  registrar.handle('telemetry:acknowledgeBanner', (_event): Promise<void> | void => {
    // Silent banner acknowledgement must not emit telemetry_opted_in.
    if (!storeRef) {
      return
    }
    // Only a pending existing-user notice may silently opt in; resolved consent is immutable here.
    const telemetry = storeRef.getSettings().telemetry
    if (telemetry?.existedBeforeTelemetryRelease !== true || telemetry?.optedIn !== null) {
      return
    }
    // Silent acknowledgement also needs the disk-write mutation cap.
    if (!consumeConsentMutationToken()) {
      return
    }
    return persistBannerAcknowledgeWithoutEmitting()
  })
}
